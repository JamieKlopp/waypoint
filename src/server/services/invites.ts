import type { Ctx } from '../context'
import { nowIso } from '../context'
import type { Invite, InviteStatus, PublicInviteInfo, Role } from '../../shared/types'
import { initialsFor } from '../../shared/mentions'
import { hashPassword, passwordMatches, verifyPassword } from '../auth'
import { newId, randomToken, sha256 } from '../util/ids'
import { HttpError, badRequest, conflict, notFound } from '../util/errors'
import { audit, requireWorkspaceAdmin, roleValue } from './admin'
import {
  activeAdminCount,
  createMember,
  findMemberByEmail,
  normalizeEmail,
  requireMember,
  setMemberPassword,
  uniqueDefaultHandle,
} from './members'
import type { Actor, InviteRow, MemberRow } from './rows'

export const INVITE_EXPIRY_DAYS = 7
export const MIN_PASSWORD_LENGTH = 10

function computeStatus(row: InviteRow, nowMs: number): InviteStatus {
  if (row.accepted_at) return 'accepted'
  if (row.revoked_at) return 'revoked'
  if (Date.parse(row.expires_at) <= nowMs) return 'expired'
  return 'pending'
}

function inviteDto(row: InviteRow & { invited_by_name?: string | null }, nowMs: number): Invite {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: computeStatus(row, nowMs),
    invitedBy: row.invited_by,
    invitedByName: row.invited_by_name ?? null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    revokedAt: row.revoked_at,
  }
}

function alphaKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, '')
}

/** Suggest a readable full name from an email address local-part (e.g. alex.rivera -> Alex Rivera). */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? ''
  const parts = local
    .split(/[._-]+/)
    .map((p) => p.replace(/d+$/g, '').trim())
    .filter(Boolean)
  if (parts.length === 0) return local.slice(0, 80)
  return parts
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(' ')
    .slice(0, 80)
}

/**
 * Find an existing member to link when an invite is accepted:
 * 1. Exact email match in this workspace.
 * 2. Unambiguous imported member with no email and no personal password whose name or username
 *    matches the invited email's local part (e.g. alexrivera1 / "Alex Rivera" for alex.rivera@...).
 */
export function findLinkableMember(ctx: Ctx, email: string): MemberRow | undefined {
  const byEmail = findMemberByEmail(ctx, email)
  if (byEmail) return byEmail
  const key = alphaKey(email.split('@')[0] ?? '')
  if (key.length < 4) return undefined
  const candidates = ctx.db
    .all<MemberRow>(
      'SELECT * FROM members WHERE workspace_id = ? AND email IS NULL AND password_hash IS NULL',
      [ctx.workspaceId],
    )
    .filter((m) => {
      const nameKey = alphaKey(m.display_name)
      const userKey = alphaKey(m.username.replace(/d+$/g, ''))
      return (nameKey && nameKey === key) || (userKey && userKey === key)
    })
  return candidates.length === 1 ? candidates[0] : undefined
}

export function listInvites(ctx: Ctx): Invite[] {
  const nowMs = ctx.now().getTime()
  const rows = ctx.db.all<InviteRow & { invited_by_name: string | null }>(
    `SELECT i.*, m.display_name AS invited_by_name
       FROM invites i
       LEFT JOIN members m ON m.id = i.invited_by
      WHERE i.workspace_id = ?
      ORDER BY i.created_at DESC`,
    [ctx.workspaceId],
  )
  return rows.map((r) => inviteDto(r, nowMs))
}

export function createInvite(
  ctx: Ctx,
  actor: Actor,
  input: { email: string; role?: Role; expiresInDays?: number },
): { invite: Invite; token: string; path: string } {
  requireWorkspaceAdmin(actor)
  const email = normalizeEmail(input.email)
  if (!email) throw badRequest('Enter an email address to invite')
  const role = input.role === undefined ? 'member' : roleValue(input.role, 'Workspace role')
  const existing = findMemberByEmail(ctx, email)
  if (existing && existing.password_hash && !existing.deactivated_at && existing.status !== 'suspended') {
    throw conflict(`An active account for ${email} already exists`)
  }
  const days = input.expiresInDays ?? INVITE_EXPIRY_DAYS
  const now = ctx.now()
  const createdAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString()
  const token = randomToken()
  const row: InviteRow = {
    id: newId('iv'),
    workspace_id: ctx.workspaceId,
    email,
    role,
    token_hash: sha256(token),
    invited_by: actor.member.id,
    created_at: createdAt,
    expires_at: expiresAt,
    accepted_at: null,
    accepted_by: null,
    revoked_at: null,
  }
  ctx.db.run(
    `INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, created_at, expires_at, accepted_at, accepted_by, revoked_at)
     VALUES ($id, $workspace_id, $email, $role, $token_hash, $invited_by, $created_at, $expires_at, $accepted_at, $accepted_by, $revoked_at)`,
    row as any,
  )
  audit(ctx, actor, 'invite.create', { id: row.id, name: email }, `Invited ${email} as ${role}`, { email, role, expiresAt })
  const invite = inviteDto({ ...row, invited_by_name: actor.member.display_name }, now.getTime())
  return { invite, token, path: `/invite/${token}` }
}

export function revokeInvite(ctx: Ctx, actor: Actor, id: string): Invite {
  requireWorkspaceAdmin(actor)
  const row = ctx.db.get<InviteRow & { invited_by_name: string | null }>(
    `SELECT i.*, m.display_name AS invited_by_name
       FROM invites i
       LEFT JOIN members m ON m.id = i.invited_by
      WHERE i.id = ? AND i.workspace_id = ?`,
    [id, ctx.workspaceId],
  )
  if (!row) throw notFound('Invite')
  if (row.accepted_at) throw badRequest('This invite has already been accepted')
  const now = nowIso(ctx)
  if (!row.revoked_at) {
    ctx.db.run('UPDATE invites SET revoked_at = ? WHERE id = ? AND workspace_id = ?', [now, id, ctx.workspaceId])
    row.revoked_at = now
    audit(ctx, actor, 'invite.revoke', { id: row.id, name: row.email }, `Revoked invite for ${row.email}`, { email: row.email })
  }
  return inviteDto(row, ctx.now().getTime())
}

function loadValidInvite(ctx: Ctx, rawToken: string): InviteRow & { invited_by_name: string | null } {
  const token = rawToken.trim()
  if (!token || token.length > 200) throw new HttpError(404, 'invite_not_found', 'This invitation link is not valid.')
  const row = ctx.db.get<InviteRow & { invited_by_name: string | null }>(
    `SELECT i.*, m.display_name AS invited_by_name
       FROM invites i
       LEFT JOIN members m ON m.id = i.invited_by
      WHERE i.workspace_id = ? AND i.token_hash = ?`,
    [ctx.workspaceId, sha256(token)],
  )
  if (!row) throw new HttpError(404, 'invite_not_found', 'This invitation link is not valid.')
  if (row.revoked_at) throw new HttpError(410, 'invite_revoked', 'This invitation has been revoked.')
  if (row.accepted_at) throw new HttpError(410, 'invite_used', 'This invitation has already been used.')
  if (Date.parse(row.expires_at) <= ctx.now().getTime()) {
    throw new HttpError(410, 'invite_expired', 'This invitation has expired.')
  }
  return row
}

export function getInviteByToken(ctx: Ctx, token: string): PublicInviteInfo {
  const row = loadValidInvite(ctx, token)
  const linkable = findLinkableMember(ctx, row.email)
  return {
    email: row.email,
    role: row.role,
    invitedByName: row.invited_by_name ?? null,
    expiresAt: row.expires_at,
    suggestedName: linkable?.display_name || nameFromEmail(row.email),
  }
}

export function validateNewPassword(password: string): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw badRequest(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  }
  if (password.length > 200) throw badRequest('Password is too long')
  return password
}

export function acceptInvite(ctx: Ctx, token: string, input: { name: string; password: string }): MemberRow {
  const row = loadValidInvite(ctx, token)
  const name = input.name.trim().slice(0, 80)
  if (!name) throw badRequest('Enter your name')
  const password = validateNewPassword(input.password)
  const passwordHash = hashPassword(password)
  const now = nowIso(ctx)

  const member = ctx.db.tx(() => {
    // Re-check inside transaction to guarantee single-use.
    const fresh = ctx.db.get<InviteRow>('SELECT * FROM invites WHERE id = ? AND workspace_id = ?', [row.id, ctx.workspaceId])
    if (!fresh || fresh.accepted_at || fresh.revoked_at || Date.parse(fresh.expires_at) <= ctx.now().getTime()) {
      throw new HttpError(410, 'invite_used', 'This invitation is no longer available.')
    }

    const existing = findLinkableMember(ctx, fresh.email)
    let target: MemberRow
    if (existing) {
      const initials = initialsFor(name).slice(0, 3).toUpperCase()
      ctx.db.run(
        `UPDATE members
            SET display_name = ?, initials = ?, email = ?, role = ?,
                status = 'active', deactivated_at = NULL,
                password_hash = ?, password_updated_at = ?, updated_at = ?
          WHERE id = ? AND workspace_id = ?`,
        [name, initials, fresh.email, fresh.role, passwordHash, now, now, existing.id, ctx.workspaceId],
      )
      target = requireMember(ctx, existing.id)
    } else {
      const username = uniqueDefaultHandle(ctx, name)
      const created = createMember(ctx, {
        displayName: name,
        username,
        email: fresh.email,
        role: fresh.role,
      })
      ctx.db.run(
        'UPDATE members SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        [passwordHash, now, now, created.id, ctx.workspaceId],
      )
      target = requireMember(ctx, created.id)
    }

    ctx.db.run('UPDATE invites SET accepted_at = ?, accepted_by = ? WHERE id = ? AND workspace_id = ?', [
      now,
      target.id,
      fresh.id,
      ctx.workspaceId,
    ])
    return target
  })

  ctx.bus.publish({ type: 'members' })
  return member
}

export function changeOwnPassword(
  ctx: Ctx,
  actor: Actor,
  input: { currentPassword: string; newPassword: string },
): MemberRow {
  const current = typeof input.currentPassword === 'string' ? input.currentPassword : ''
  if (!current) throw badRequest('Enter your current password')
  const member = requireMember(ctx, actor.member.id)
  const valid = member.password_hash ? verifyPassword(current, member.password_hash) : passwordMatches(ctx.config, current)
  if (!valid) throw badRequest('Current password is not right')
  const next = validateNewPassword(input.newPassword)
  return setMemberPassword(ctx, member.id, hashPassword(next))
}

export function adminSetMemberPassword(
  ctx: Ctx,
  actor: Actor,
  id: string,
  newPassword: string,
): MemberRow {
  requireWorkspaceAdmin(actor)
  const target = requireMember(ctx, id)
  const validated = validateNewPassword(newPassword)
  const updated = setMemberPassword(ctx, target.id, hashPassword(validated))
  audit(
    ctx,
    actor,
    'member.password_reset',
    { id: target.id, name: target.display_name },
    `Set password for ${target.display_name}`,
    { memberId: target.id },
  )
  ctx.bus.publish({ type: 'members' })
  return updated
}

export function adminPatchMember(
  ctx: Ctx,
  actor: Actor,
  id: string,
  patch: { role?: Role; active?: boolean; email?: string | null; password?: string },
): MemberRow {
  requireWorkspaceAdmin(actor)
  const target = requireMember(ctx, id)
  if (patch.active === false && target.id === actor.member.id) {
    throw badRequest('You cannot deactivate your own account')
  }
  const demoting = patch.role !== undefined && patch.role !== 'admin' && target.role === 'admin'
  const deactivating = patch.active === false && target.role === 'admin' && !target.deactivated_at && target.status === 'active'
  if ((demoting || deactivating) && activeAdminCount(ctx) <= 1) {
    throw badRequest('The workspace needs at least one active admin')
  }
  const nextRole = patch.role !== undefined ? roleValue(patch.role, 'Workspace role') : target.role
  const nextDeactivatedAt =
    patch.active === undefined ? target.deactivated_at : patch.active ? null : target.deactivated_at ?? nowIso(ctx)
  const nextStatus = patch.active === undefined ? target.status : patch.active ? 'active' : 'suspended'
  let nextEmail = target.email
  if (patch.email !== undefined) {
    nextEmail = normalizeEmail(patch.email)
    if (nextEmail) {
      const existing = ctx.db.get<{ id: string }>(
        'SELECT id FROM members WHERE workspace_id = ? AND lower(email) = ? AND id != ?',
        [ctx.workspaceId, nextEmail, id],
      )
      if (existing) throw badRequest('Another member already uses that email address')
    }
  }
  const now = nowIso(ctx)
  ctx.db.run(
    'UPDATE members SET role = ?, email = ?, deactivated_at = ?, status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
    [nextRole, nextEmail, nextDeactivatedAt, nextStatus, now, id, ctx.workspaceId],
  )
  if (patch.password !== undefined) {
    const validated = validateNewPassword(patch.password)
    setMemberPassword(ctx, id, hashPassword(validated))
  }
  if (nextDeactivatedAt && !target.deactivated_at) {
    ctx.db.run('UPDATE sessions SET member_id = NULL WHERE member_id = ?', [id])
  }
  audit(ctx, actor, 'member.update', { id: target.id, name: target.display_name }, `Updated ${target.display_name}`, {
    role: nextRole,
    email: nextEmail,
    active: nextStatus === 'active',
    ...(patch.password !== undefined ? { passwordUpdated: true } : {}),
  })
  ctx.bus.publish({ type: 'members' })
  return requireMember(ctx, id)
}
