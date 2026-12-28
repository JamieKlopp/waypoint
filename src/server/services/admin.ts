import type { Ctx } from '../context'
import { nowIso } from '../context'
import { recordAudit } from './auditLog'
import type { Role, MemberStatus } from '../../shared/types'
import { initialsFor, normalizeUsername } from '../../shared/mentions'
import { badRequest, conflict, forbidden, notFound } from '../util/errors'
import {
  activeAdminCount,
  assertEmailFree,
  createMember,
  findMemberByUsername,
  normalizeEmail,
  requireMember,
  uniqueDefaultHandle,
} from './members'
import { addBoardMember, boardAdminCount, removeBoardMember, updateBoardMember } from './boards'
import { logActivity } from './activity'
import type { Actor, MemberRow } from './rows'

/**
 * Admin Console: workspace user management. Every function here is for workspace admins only;
 * routes call requireWorkspaceAdmin first, and the services check again.
 */

export const WORKSPACE_ROLES: Role[] = ['admin', 'member', 'observer']
export const BOARD_ROLES: Role[] = ['admin', 'member', 'observer']

export interface AdminBoardAccess {
  boardId: string
  title: string
  role: Role
  visibility: string
  archived: boolean
  addedAt: string
}

export interface AdminUser {
  id: string
  username: string
  displayName: string
  initials: string
  color: string
  email: string | null
  role: Role
  status: MemberStatus
  createdAt: string
  updatedAt: string | null
  external: boolean
  boards: AdminBoardAccess[]
  assignedCards: number
}

export interface AuditEntry {
  id: number
  actorId: string | null
  actorName: string | null
  action: string
  targetId: string | null
  targetName: string | null
  summary: string
  details: Record<string, unknown>
  createdAt: string
}

export function requireWorkspaceAdmin(actor: Actor): void {
  const m = actor.member
  if (m.role !== 'admin' || m.deactivated_at || m.status === 'suspended') {
    throw forbidden('Only workspace admins can use the Admin Console')
  }
}

export function roleValue(value: unknown, what = 'Role'): Role {
  if (value === 'admin' || value === 'member' || value === 'observer' || value === 'viewer') return value
  throw badRequest(what + ' must be admin, member, viewer or observer')
}

export function statusValue(value: unknown): MemberStatus {
  if (value === 'active' || value === 'suspended') return value
  throw badRequest('Status must be active or suspended')
}

function statusOf(m: MemberRow): MemberStatus {
  return m.deactivated_at || m.status === 'suspended' ? 'suspended' : 'active'
}

export function audit(
  ctx: Ctx,
  actor: Actor,
  action: string,
  target: { id: string; name: string } | null,
  summary: string,
  details: Record<string, unknown> = {},
): void {
  ctx.db.run(
    'INSERT INTO admin_audit_log (workspace_id, actor_id, actor_name, action, target_id, target_name, summary, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [ctx.workspaceId, actor.member.id, actor.member.display_name, action, target?.id ?? null, target?.name ?? null, summary, JSON.stringify(details), nowIso(ctx)],
  )
  try {
    recordAudit(ctx, {
      actor,
      boardId: typeof details.boardId === 'string' ? details.boardId : null,
      actionType: action,
      summary,
      after: Object.keys(details).length > 0 ? details : null,
    })
  } catch {
    /* ignore */
  }
}

export function listAudit(ctx: Ctx, limit = 100): AuditEntry[] {
  const rows = ctx.db.all<any>('SELECT * FROM admin_audit_log WHERE workspace_id = ? ORDER BY id DESC LIMIT ?', [
    ctx.workspaceId,
    Math.max(1, Math.min(500, limit)),
  ])
  return rows.map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    actorName: r.actor_name,
    action: r.action,
    targetId: r.target_id,
    targetName: r.target_name,
    summary: r.summary,
    details: safeParse(r.details),
    createdAt: r.created_at,
  }))
}

function safeParse(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

export function adminBoards(ctx: Ctx) {
  return ctx.db
    .all<{ id: string; title: string; visibility: string; archived_at: string | null; is_template: number }>(
      'SELECT id, title, visibility, archived_at, is_template FROM boards WHERE workspace_id = ? ORDER BY archived_at IS NOT NULL, title COLLATE NOCASE',
      [ctx.workspaceId],
    )
    .map((b) => ({ id: b.id, title: b.title, visibility: b.visibility, archived: !!b.archived_at, template: !!b.is_template }))
}

export function adminUser(ctx: Ctx, m: MemberRow): AdminUser {
  const boards = ctx.db
    .all<{ board_id: string; title: string; role: Role; visibility: string; archived_at: string | null; added_at: string }>(
      'SELECT bm.board_id, b.title, bm.role, b.visibility, b.archived_at, bm.added_at FROM board_members bm JOIN boards b ON b.id = bm.board_id WHERE bm.member_id = ? ORDER BY b.title COLLATE NOCASE',
      [m.id],
    )
    .map((b) => ({ boardId: b.board_id, title: b.title, role: b.role, visibility: b.visibility, archived: !!b.archived_at, addedAt: b.added_at }))
  const assigned = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_members WHERE member_id = ?', [m.id])!.n
  return {
    id: m.id,
    username: m.username,
    displayName: m.display_name,
    initials: m.initials,
    color: m.color,
    email: m.email,
    role: m.role,
    status: statusOf(m),
    createdAt: m.created_at,
    updatedAt: m.updated_at ?? null,
    external: !!m.external_id,
    boards,
    assignedCards: assigned,
  }
}

export function listAdminUsers(ctx: Ctx): AdminUser[] {
  return ctx.db
    .all<MemberRow>('SELECT * FROM members WHERE workspace_id = ? ORDER BY display_name COLLATE NOCASE', [ctx.workspaceId])
    .map((m) => adminUser(ctx, m))
}

export interface AdminCreateInput {
  displayName?: string
  email?: string | null
  username?: string
  role?: Role
  boards?: { boardId: string; role: Role }[]
}

export function adminCreateUser(ctx: Ctx, actor: Actor, input: AdminCreateInput): AdminUser {
  requireWorkspaceAdmin(actor)
  const displayName = (input.displayName ?? '').trim()
  if (!displayName) throw badRequest('Full name is required')
  const email = normalizeEmail(input.email)
  if (!email) throw badRequest('Email address is required')
  assertEmailFree(ctx, email)
  let username = (input.username ?? '').trim()
  if (username) {
    const u = normalizeUsername(username)
    if (!u) throw badRequest('Usernames may contain letters, numbers, dot, dash and underscore')
    if (findMemberByUsername(ctx, u)) throw conflict('The username @' + u + ' is already taken')
    username = u
  } else {
    username = uniqueDefaultHandle(ctx, displayName)
  }
  const role = input.role ?? 'member'
  const boards = input.boards ?? []
  const seen = new Set<string>()
  for (const b of boards) {
    if (seen.has(b.boardId)) throw badRequest('A board is listed twice')
    seen.add(b.boardId)
  }
  return ctx.db.tx(() => {
    const created = createMember(ctx, { displayName, email, username, role })
    for (const b of boards) addBoardMember(ctx, actor, b.boardId, created.id, b.role)
    audit(ctx, actor, 'user.create', { id: created.id, name: created.display_name },
      'Added ' + created.display_name + ' (' + email + ') as workspace ' + role + (boards.length ? ' with access to ' + boards.length + ' board' + (boards.length === 1 ? '' : 's') : ''),
      { email, username, role, boards })
    return adminUser(ctx, requireMember(ctx, created.id))
  })
}

export interface AdminUpdateInput {
  displayName?: string
  email?: string | null
  username?: string
  role?: Role
  status?: MemberStatus
}

export function adminUpdateUser(ctx: Ctx, actor: Actor, id: string, patch: AdminUpdateInput): AdminUser {
  requireWorkspaceAdmin(actor)
  const target = requireMember(ctx, id)
  const self = actor.member.id === id
  const wasActiveAdmin = target.role === 'admin' && statusOf(target) === 'active'
  const demoting = patch.role !== undefined && patch.role !== 'admin' && target.role === 'admin'
  const suspending = patch.status === 'suspended' && statusOf(target) === 'active'
  if (self && demoting) throw conflict('You cannot remove your own workspace admin role. Ask another admin to do it.')
  if (self && suspending) throw conflict('You cannot suspend your own account')
  if (wasActiveAdmin && (demoting || suspending) && activeAdminCount(ctx) <= 1) {
    throw conflict('The workspace needs at least one active workspace admin')
  }
  const changes: Record<string, { from: unknown; to: unknown }> = {}
  const next = { ...target }
  if (patch.displayName !== undefined) {
    const v = patch.displayName.trim().slice(0, 80)
    if (!v) throw badRequest('Full name is required')
    if (v !== target.display_name) {
      changes.displayName = { from: target.display_name, to: v }
      next.display_name = v
      next.initials = initialsFor(v).slice(0, 3).toUpperCase()
    }
  }
  if (patch.username !== undefined) {
    const u = normalizeUsername(patch.username)
    if (!u) throw badRequest('Usernames may contain letters, numbers, dot, dash and underscore')
    const clash = findMemberByUsername(ctx, u)
    if (clash && clash.id !== id) throw conflict('The username @' + u + ' is already taken')
    if (u !== target.username) {
      changes.username = { from: target.username, to: u }
      next.username = u
    }
  }
  if (patch.email !== undefined) {
    const e = normalizeEmail(patch.email)
    assertEmailFree(ctx, e, id)
    if (e !== target.email) {
      changes.email = { from: target.email, to: e }
      next.email = e
    }
  }
  if (patch.role !== undefined && patch.role !== target.role) {
    changes.role = { from: target.role, to: patch.role }
    next.role = patch.role
  }
  if (patch.status !== undefined && patch.status !== statusOf(target)) {
    changes.status = { from: statusOf(target), to: patch.status }
    next.status = patch.status
    next.deactivated_at = patch.status === 'suspended' ? nowIso(ctx) : null
  }
  if (Object.keys(changes).length === 0) return adminUser(ctx, target)
  next.updated_at = nowIso(ctx)
  ctx.db.tx(() => {
    ctx.db.run(
      'UPDATE members SET display_name = ?, initials = ?, username = ?, email = ?, role = ?, status = ?, deactivated_at = ?, updated_at = ? WHERE id = ?',
      [next.display_name, next.initials, next.username, next.email, next.role, next.status, next.deactivated_at, next.updated_at, id],
    )
    // A suspended person is signed out of their identity at once; the shared site session stays.
    if (changes.status && next.status === 'suspended') ctx.db.run('UPDATE sessions SET member_id = NULL WHERE member_id = ?', [id])
    const parts: string[] = []
    if (changes.email) parts.push('email ' + (changes.email.from ?? '(none)') + ' → ' + (changes.email.to ?? '(none)'))
    if (changes.displayName) parts.push('name → ' + next.display_name)
    if (changes.username) parts.push('username @' + changes.username.from + ' → @' + next.username)
    if (changes.role) parts.push('workspace role ' + changes.role.from + ' → ' + next.role)
    if (changes.status) parts.push(next.status === 'suspended' ? 'suspended' : 'reactivated')
    const action = changes.status && Object.keys(changes).length === 1
      ? next.status === 'suspended' ? 'user.suspend' : 'user.reactivate'
      : changes.role && Object.keys(changes).length === 1 ? 'user.role' : changes.email && Object.keys(changes).length === 1 ? 'user.email' : 'user.update'
    audit(ctx, actor, action, { id, name: next.display_name }, 'Updated ' + next.display_name + ': ' + parts.join('; '), { changes })
  })
  ctx.bus.publish({ type: 'members' })
  ctx.bus.publish({ type: 'boards' })
  return adminUser(ctx, requireMember(ctx, id))
}

export function adminSetBoardRole(ctx: Ctx, actor: Actor, id: string, boardId: string, role: Role | null): AdminUser {
  requireWorkspaceAdmin(actor)
  const target = requireMember(ctx, id)
  const board = ctx.db.get<{ id: string; title: string }>('SELECT id, title FROM boards WHERE id = ? AND workspace_id = ?', [boardId, ctx.workspaceId])
  if (!board) throw notFound('Board')
  const existing = ctx.db.get<{ role: Role }>('SELECT role FROM board_members WHERE board_id = ? AND member_id = ?', [boardId, id])
  ctx.db.tx(() => {
    if (role === null) {
      if (!existing) throw notFound('Board access')
      if (existing.role === 'admin' && boardAdminCount(ctx, boardId) <= 1) {
        throw conflict('“' + board.title + '” needs at least one board admin. Make someone else a board admin first.')
      }
      removeBoardMember(ctx, actor, boardId, id)
      audit(ctx, actor, 'board.remove', { id, name: target.display_name }, 'Removed ' + target.display_name + ' from “' + board.title + '”', { boardId, previousRole: existing.role })
    } else if (existing) {
      if (existing.role === role) return
      if (existing.role === 'admin' && boardAdminCount(ctx, boardId) <= 1) {
        throw conflict('“' + board.title + '” needs at least one board admin. Make someone else a board admin first.')
      }
      updateBoardMember(ctx, actor, boardId, id, role)
      audit(ctx, actor, 'board.role', { id, name: target.display_name }, 'Changed ' + target.display_name + ' on “' + board.title + '” from board ' + existing.role + ' to board ' + role, { boardId, from: existing.role, to: role })
    } else {
      if (statusOf(target) === 'suspended') throw conflict('Reactivate ' + target.display_name + ' before giving board access')
      addBoardMember(ctx, actor, boardId, id, role)
      audit(ctx, actor, 'board.add', { id, name: target.display_name }, 'Gave ' + target.display_name + ' board ' + role + ' access to “' + board.title + '”', { boardId, role })
    }
  })
  return adminUser(ctx, requireMember(ctx, id))
}

/**
 * Safety net for deleting a member. Every table with a foreign key to members(id) must let go of the person
 * before the row can go, or SQLite refuses with "FOREIGN KEY constraint failed". The explicit statements in
 * adminDeleteUser keep the history (comments, activity) readable; this clears anything they did not name,
 * such as a column added later: nullable columns are cleared, required ones lose the row.
 */
function releaseMemberReferences(ctx: Ctx, id: string): void {
  const ident = /^[A-Za-z_][A-Za-z0-9_]*$/
  const tables = ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  for (const { name } of tables) {
    if (!ident.test(name)) continue
    const fks = ctx.db.all<{ table: string; from: string }>('SELECT "table", "from" FROM pragma_foreign_key_list(?)', [name])
    for (const fk of fks) {
      if (fk.table !== 'members' || !ident.test(fk.from)) continue
      const col = ctx.db.get<{ notnull: number }>('SELECT "notnull" FROM pragma_table_info(?) WHERE name = ?', [name, fk.from])
      if (col && col.notnull) ctx.db.run('DELETE FROM ' + name + ' WHERE ' + fk.from + ' = ?', [id])
      else ctx.db.run('UPDATE ' + name + ' SET ' + fk.from + ' = NULL WHERE ' + fk.from + ' = ?', [id])
    }
  }
}

export interface DeleteResult {
  deleted: { id: string; displayName: string; username: string }
  boardsRemoved: number
  cardsUnassigned: number
  commentsKept: number
  boardAdminHandedOver: string[]
}

/**
 * Deletes a person for good. Their comments and activity stay, signed with their name;
 * created-by links are cleared; card assignments, board memberships, stars and notifications are removed.
 * Boards where they were the only board admin get the deleting admin as board admin.
 */
export function adminDeleteUser(ctx: Ctx, actor: Actor, id: string, confirmUsername: string | undefined): DeleteResult {
  requireWorkspaceAdmin(actor)
  const target = requireMember(ctx, id)
  if (actor.member.id === id) throw conflict('You cannot delete your own account')
  if (target.role === 'admin' && statusOf(target) === 'active' && activeAdminCount(ctx) <= 1) {
    throw conflict('The workspace needs at least one active workspace admin')
  }
  // Accept "riley", "Riley" and "@riley": the dialog and the API both show the username with an @.
  if ((confirmUsername ?? '').trim().replace(/^@+/, '').trim().toLowerCase() !== target.username) {
    throw badRequest('To confirm, send the username @' + target.username)
  }
  const name = target.display_name
  const now = nowIso(ctx)
  const result = ctx.db.tx(() => {
    const soleAdminBoards = ctx.db.all<{ board_id: string; title: string }>(
      `SELECT bm.board_id, b.title FROM board_members bm JOIN boards b ON b.id = bm.board_id
        WHERE bm.member_id = ? AND bm.role = 'admin'
          AND NOT EXISTS (SELECT 1 FROM board_members o JOIN members om ON om.id = o.member_id
                           WHERE o.board_id = bm.board_id AND o.member_id <> bm.member_id AND o.role = 'admin' AND om.deactivated_at IS NULL)`,
      [id],
    )
    for (const b of soleAdminBoards) {
      ctx.db.run(
        `INSERT INTO board_members (board_id, member_id, role, added_at) VALUES (?, ?, 'admin', ?)
         ON CONFLICT (board_id, member_id) DO UPDATE SET role = 'admin'`,
        [b.board_id, actor.member.id, now],
      )
    }
    const boardIds = ctx.db.all<{ board_id: string }>('SELECT board_id FROM board_members WHERE member_id = ?', [id]).map((r) => r.board_id)
    const commentsKept = ctx.db.run('UPDATE comments SET author_name = COALESCE(author_name, ?), member_id = NULL WHERE member_id = ?', [name, id]).changes
    ctx.db.run('UPDATE activity SET actor_name = COALESCE(actor_name, ?), member_id = NULL WHERE member_id = ?', [name, id])
    for (const t of ['boards', 'cards', 'attachments', 'card_links', 'card_templates', 'jira_links']) {
      ctx.db.run(`UPDATE ${t} SET created_by = NULL WHERE created_by = ?`, [id])
    }
    ctx.db.run('UPDATE check_items SET checked_by = NULL WHERE checked_by = ?', [id])
    ctx.db.run('UPDATE check_items SET assignee_id = NULL WHERE assignee_id = ?', [id])
    const cardsUnassigned = ctx.db.run('DELETE FROM card_members WHERE member_id = ?', [id]).changes
    const boardsRemoved = ctx.db.run('DELETE FROM board_members WHERE member_id = ?', [id]).changes
    ctx.db.run('DELETE FROM board_stars WHERE member_id = ?', [id])
    ctx.db.run('DELETE FROM notifications WHERE member_id = ?', [id])
    ctx.db.run('UPDATE notifications SET actor_id = NULL WHERE actor_id = ?', [id])
    ctx.db.run('UPDATE sessions SET member_id = NULL WHERE member_id = ?', [id])
    releaseMemberReferences(ctx, id)
    ctx.db.run('DELETE FROM members WHERE id = ?', [id])
    for (const boardId of boardIds) {
      logActivity(ctx, { boardId, memberId: actor.member.id, type: 'board_member_removed', data: { member: { id, name } } })
    }
    const res: DeleteResult = {
      deleted: { id, displayName: name, username: target.username },
      boardsRemoved,
      cardsUnassigned,
      commentsKept,
      boardAdminHandedOver: soleAdminBoards.map((b) => b.title),
    }
    audit(ctx, actor, 'user.delete', { id, name },
      'Deleted ' + name + ' (@' + target.username + (target.email ? ', ' + target.email : '') + '): removed from ' + boardsRemoved + ' board' + (boardsRemoved === 1 ? '' : 's') + ', unassigned from ' + cardsUnassigned + ' card' + (cardsUnassigned === 1 ? '' : 's') + ', kept ' + commentsKept + ' comment' + (commentsKept === 1 ? '' : 's'),
      { ...res, email: target.email, role: target.role })
    return res
  })
  ctx.bus.publish({ type: 'members' })
  ctx.bus.publish({ type: 'boards' })
  return result
}
