import type { Ctx } from '../context'
import { nowIso } from '../context'
import type { AgentMeta, Member, Role } from '../../shared/types'
import { AVATAR_COLORS } from '../../shared/palette'
import { PROFILE_HANDLE_RE, defaultHandleFor, initialsFor, normalizeUsername } from '../../shared/mentions'
import { newId } from '../util/ids'
import { badRequest, conflict, forbidden, notFound } from '../util/errors'
import type { Actor, MemberRow } from './rows'

export function parseAgentMeta(raw: string | null | undefined): AgentMeta | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as AgentMeta
  } catch {
    return null
  }
}

export function memberDto(m: MemberRow): Member {
  const memberType = m.member_type === 'agent' ? 'agent' : 'human'
  return {
    id: m.id,
    username: m.username,
    displayName: m.display_name,
    initials: m.initials,
    color: m.color,
    role: m.role,
    email: m.email,
    deactivated: !!m.deactivated_at,
    status: m.status ?? (m.deactivated_at ? 'suspended' : 'active'),
    hasPassword: !!m.password_hash,
    avatarUrl: avatarUrlFor(m),
    memberType,
    agentMeta: memberType === 'agent' ? parseAgentMeta(m.agent_meta_json) : null,
  }
}

/** Relative URL of a member's profile picture. The version tag changes whenever the picture is replaced. */
export function avatarUrlFor(m: Pick<MemberRow, 'id' | 'avatar_key'>): string | null {
  if (!m.avatar_key) return null
  const version = m.avatar_key.replace(/[^a-z0-9]/gi, '').slice(-12)
  return 'files/avatars/' + encodeURIComponent(m.id) + '?v=' + version
}

export function listMembers(ctx: Ctx, opts: { includeDeactivated?: boolean } = {}): MemberRow[] {
  return ctx.db.all<MemberRow>(
    `SELECT * FROM members WHERE workspace_id = ? ${opts.includeDeactivated ? '' : 'AND deactivated_at IS NULL'}
     ORDER BY display_name COLLATE NOCASE`,
    [ctx.workspaceId],
  )
}

export function getMember(ctx: Ctx, id: string): MemberRow | undefined {
  return ctx.db.get<MemberRow>('SELECT * FROM members WHERE id = ? AND workspace_id = ?', [id, ctx.workspaceId])
}

export function requireMember(ctx: Ctx, id: string): MemberRow {
  const m = getMember(ctx, id)
  if (!m) throw notFound('Member')
  return m
}

export function findMemberByUsername(ctx: Ctx, username: string): MemberRow | undefined {
  return ctx.db.get<MemberRow>('SELECT * FROM members WHERE workspace_id = ? AND username = ?', [
    ctx.workspaceId,
    username.toLowerCase(),
  ])
}

export function findMembersByUsernames(ctx: Ctx, usernames: string[]): MemberRow[] {
  if (usernames.length === 0) return []
  return ctx.db.all<MemberRow>(
    `SELECT * FROM members WHERE workspace_id = ? AND deactivated_at IS NULL
     AND username IN (SELECT value FROM json_each(?))`,
    [ctx.workspaceId, JSON.stringify(usernames.map((u) => u.toLowerCase()))],
  )
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/

/** Trims and lower-cases an email address; empty means none. Throws if the format is wrong. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase()
  if (!v) return null
  if (v.length > 200 || !EMAIL_RE.test(v)) throw badRequest('Enter a valid email address, like name@example.com')
  return v
}

export function findMemberByEmail(ctx: Ctx, email: string): MemberRow | undefined {
  return ctx.db.get<MemberRow>('SELECT * FROM members WHERE workspace_id = ? AND email = ?', [ctx.workspaceId, email.toLowerCase()])
}

export function assertEmailFree(ctx: Ctx, email: string | null, exceptId?: string): void {
  if (!email) return
  const clash = findMemberByEmail(ctx, email)
  if (clash && clash.id !== exceptId) throw conflict(`The email ${email} is already used by ${clash.display_name}`)
}

/** Active workspace admins (not suspended or deactivated). */
export function activeAdminCount(ctx: Ctx): number {
  return ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM members WHERE workspace_id = ? AND role = 'admin' AND deactivated_at IS NULL AND status = 'active'`,
    [ctx.workspaceId],
  )!.n
}

/**
 * Default tag for a new person: @firstlast from their display name (lowercase letters only).
 * When that tag is taken, a number is appended: firstlast2, firstlast3, ...
 */
export function uniqueDefaultHandle(ctx: Ctx, displayName: string): string {
  const base = defaultHandleFor(displayName) || 'member'
  let candidate = base
  let n = 2
  while (findMemberByUsername(ctx, candidate)) {
    candidate = base + String(n++)
  }
  return candidate
}

export function uniqueUsername(ctx: Ctx, desired: string): string {
  const base = normalizeUsername(desired) || 'member'
  let candidate = base
  let n = 2
  while (findMemberByUsername(ctx, candidate)) {
    candidate = `${base}${n++}`
  }
  return candidate
}

export interface CreateMemberInput {
  displayName: string
  username?: string
  initials?: string
  email?: string | null
  role?: Role
  color?: string
  externalId?: string | null
  sourceId?: string | null
}

export function createMember(ctx: Ctx, input: CreateMemberInput): MemberRow {
  const displayName = input.displayName.trim().slice(0, 80)
  if (!displayName) throw badRequest('A display name is required')
  let username: string
  if (input.username) {
    username = normalizeUsername(input.username)
    if (!username) throw badRequest('Usernames may contain letters, numbers, dot, dash and underscore')
    if (findMemberByUsername(ctx, username)) throw conflict(`The username @${username} is already taken`)
  } else {
    username = uniqueDefaultHandle(ctx, displayName)
  }
  const email = normalizeEmail(input.email)
  assertEmailFree(ctx, email)
  const count = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM members WHERE workspace_id = ?', [ctx.workspaceId])!.n
  const now = nowIso(ctx)
  const row: MemberRow = {
    id: newId('mb'),
    workspace_id: ctx.workspaceId,
    username,
    display_name: displayName,
    initials: (input.initials?.trim() || initialsFor(displayName)).slice(0, 3).toUpperCase(),
    email,
    color: input.color && AVATAR_COLORS.includes(input.color) ? input.color : AVATAR_COLORS[count % AVATAR_COLORS.length],
    role: input.role ?? 'member',
    external_id: input.externalId ?? null,
    source_id: input.sourceId ?? null,
    deactivated_at: null,
    created_at: now,
    status: 'active',
    updated_at: now,
  }
  ctx.db.run(
    `INSERT INTO members (id, workspace_id, username, display_name, initials, email, color, role, external_id, source_id, deactivated_at, created_at, status, updated_at)
     VALUES ($id, $workspace_id, $username, $display_name, $initials, $email, $color, $role, $external_id, $source_id, $deactivated_at, $created_at, $status, $updated_at)`,
    row as any,
  )
  ctx.bus.publish({ type: 'members' })
  return row
}

export interface UpdateMemberInput {
  displayName?: string
  initials?: string
  email?: string | null
  color?: string
  role?: Role
  deactivated?: boolean
  username?: string
}

export function updateMember(ctx: Ctx, actor: Actor, id: string, patch: UpdateMemberInput): MemberRow {
  const target = requireMember(ctx, id)
  const isSelf = actor.member.id === id
  const isAdmin = actor.member.role === 'admin'
  if (!isSelf && !isAdmin) throw forbidden('Only workspace admins can edit other members')
  if ((patch.role !== undefined || patch.deactivated !== undefined) && !isAdmin) {
    throw forbidden('Only workspace admins can change roles or deactivate members')
  }
  const demoting = patch.role !== undefined && patch.role !== 'admin' && target.role === 'admin'
  const deactivating = patch.deactivated === true && target.role === 'admin' && !target.deactivated_at
  if (demoting || deactivating) {
    if (activeAdminCount(ctx) <= 1) throw badRequest('The workspace needs at least one active admin')
  }
  const next = { ...target }
  if (patch.displayName !== undefined) {
    const v = patch.displayName.trim().slice(0, 80)
    if (!v) throw badRequest('A display name is required')
    next.display_name = v
  }
  if (patch.username !== undefined) {
    const u = normalizeUsername(patch.username)
    if (!u) throw badRequest('Invalid username')
    const clash = findMemberByUsername(ctx, u)
    if (clash && clash.id !== id) throw conflict(`The username @${u} is already taken`)
    next.username = u
  }
  if (patch.initials !== undefined) next.initials = (patch.initials.trim() || initialsFor(next.display_name)).slice(0, 3).toUpperCase()
  if (patch.email !== undefined) {
    next.email = normalizeEmail(patch.email)
    assertEmailFree(ctx, next.email, id)
  }
  if (patch.color !== undefined && AVATAR_COLORS.includes(patch.color)) next.color = patch.color
  if (patch.role !== undefined) next.role = patch.role
  if (patch.deactivated !== undefined) {
    next.deactivated_at = patch.deactivated ? target.deactivated_at ?? nowIso(ctx) : null
    next.status = patch.deactivated ? 'suspended' : 'active'
  }
  next.updated_at = nowIso(ctx)
  ctx.db.run(
    `UPDATE members SET username = $username, display_name = $display_name, initials = $initials, email = $email,
       color = $color, role = $role, deactivated_at = $deactivated_at, status = $status, updated_at = $updated_at WHERE id = $id`,
    {
      id,
      username: next.username,
      display_name: next.display_name,
      initials: next.initials,
      email: next.email,
      color: next.color,
      role: next.role,
      deactivated_at: next.deactivated_at,
      status: next.status,
      updated_at: next.updated_at,
    },
  )
  if (next.deactivated_at && !target.deactivated_at) {
    ctx.db.run('UPDATE sessions SET member_id = NULL WHERE member_id = ?', [id])
  }
  ctx.bus.publish({ type: 'members' })
  return next
}

/**
 * Self-service profile edit: display name and @tag. Only the person themself or a workspace admin.
 * A changed tag must be lowercase letters, optionally ending in digits; an unchanged tag is kept as is.
 */
export function updateOwnProfile(
  ctx: Ctx,
  actor: Actor,
  id: string,
  patch: { displayName?: string; username?: string },
): MemberRow {
  const target = requireMember(ctx, id)
  if (actor.member.id !== id && actor.member.role !== 'admin') throw forbidden('You can only edit your own profile')
  const next: UpdateMemberInput = {}
  if (patch.displayName !== undefined) next.displayName = patch.displayName
  if (patch.username !== undefined) {
    const raw = patch.username.trim().replace(/^@+/, '').toLowerCase()
    if (raw !== target.username) {
      if (!PROFILE_HANDLE_RE.test(raw)) {
        throw badRequest('Tags use lowercase letters only, with an optional number at the end (for example @averychen)')
      }
      next.username = raw
    }
  }
  const updated = updateMember(ctx, actor, id, next)
  if (patch.displayName !== undefined && updated.display_name !== target.display_name) {
    const initials = initialsFor(updated.display_name).slice(0, 3).toUpperCase()
    ctx.db.run('UPDATE members SET initials = ? WHERE id = ?', [initials, id])
    return requireMember(ctx, id)
  }
  return updated
}

export function setMemberPassword(ctx: Ctx, memberId: string, passwordHash: string): MemberRow {
  const now = nowIso(ctx)
  ctx.db.run(
    'UPDATE members SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
    [passwordHash, now, now, memberId, ctx.workspaceId],
  )
  ctx.bus.publish({ type: 'members' })
  return requireMember(ctx, memberId)
}
