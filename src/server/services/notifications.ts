import type { Ctx } from '../context'
import type { Notification, NotificationType } from '../../shared/types'
import { extractMentions } from '../../shared/mentions'
import { newId } from '../util/ids'
import { excerpt } from '../util/text'
import { accessFor, getBoardRow } from './permissions'
import { findMembersByUsernames, getMember } from './members'
import type { CardRow, MemberRow } from './rows'

interface NotifyInput {
  memberId: string
  type: NotificationType
  boardId?: string | null
  cardId?: string | null
  actorId?: string | null
  data?: Notification['data']
  dedupeKey?: string | null
}

export function notify(ctx: Ctx, input: NotifyInput): boolean {
  if (input.actorId && input.actorId === input.memberId) return false
  const member = getMember(ctx, input.memberId)
  if (!member || member.deactivated_at) return false
  if (input.boardId) {
    const board = getBoardRow(ctx, input.boardId)
    if (!board || !accessFor(ctx, member, board).canView) return false
  }
  const id = newId('nt')
  const r = ctx.db.run(
    `INSERT OR IGNORE INTO notifications (id, member_id, type, board_id, card_id, actor_id, data, dedupe_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.memberId,
      input.type,
      input.boardId ?? null,
      input.cardId ?? null,
      input.actorId ?? null,
      JSON.stringify(input.data ?? {}),
      input.dedupeKey ?? null,
      ctx.now().toISOString(),
    ],
  )
  if (r.changes > 0) {
    ctx.bus.publish({ type: 'notification', memberId: input.memberId, notificationId: id, notificationReason: 'created' })
  }
  return r.changes > 0
}

/** Notifies members newly @mentioned in `text`; returns the ids notified. */
export function notifyMentions(
  ctx: Ctx,
  opts: { text: string; previousText?: string; actor: MemberRow; card: CardRow; boardTitle: string },
): string[] {
  const before = new Set(extractMentions(opts.previousText ?? ''))
  const fresh = extractMentions(opts.text).filter((u) => !before.has(u))
  const members = findMembersByUsernames(ctx, fresh)
  const notified: string[] = []
  for (const m of members) {
    const ok = notify(ctx, {
      memberId: m.id,
      type: 'mention',
      boardId: opts.card.board_id,
      cardId: opts.card.id,
      actorId: opts.actor.id,
      data: { cardTitle: opts.card.title, boardTitle: opts.boardTitle, excerpt: excerpt(opts.text, 160) },
    })
    if (ok) notified.push(m.id)
  }
  return notified
}

interface NotificationRow {
  id: string
  type: NotificationType
  board_id: string | null
  card_id: string | null
  actor_id: string | null
  data: string
  created_at: string
  read_at: string | null
}

function dto(r: NotificationRow): Notification {
  let data: Notification['data'] = {}
  try {
    data = JSON.parse(r.data)
  } catch {
    /* ignore */
  }
  return {
    id: r.id,
    type: r.type,
    boardId: r.board_id,
    cardId: r.card_id,
    actorId: r.actor_id,
    data,
    createdAt: r.created_at,
    readAt: r.read_at,
  }
}

export function listNotifications(ctx: Ctx, memberId: string, opts: { unreadOnly?: boolean; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
  const rows = ctx.db.all<NotificationRow>(
    `SELECT * FROM notifications WHERE member_id = ? ${opts.unreadOnly ? 'AND read_at IS NULL' : ''}
     ORDER BY created_at DESC LIMIT ?`,
    [memberId, limit],
  )
  return rows.map(dto)
}

export function unreadCount(ctx: Ctx, memberId: string): number {
  return ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE member_id = ? AND read_at IS NULL', [
    memberId,
  ])!.n
}

export function markRead(ctx: Ctx, memberId: string, ids: string[] | 'all', read = true): number {
  const at = read ? ctx.now().toISOString() : null
  const r =
    ids === 'all'
      ? ctx.db.run('UPDATE notifications SET read_at = ? WHERE member_id = ? AND read_at IS NULL', [at, memberId])
      : ctx.db.run(
          `UPDATE notifications SET read_at = ? WHERE member_id = ? AND id IN (SELECT value FROM json_each(?))`,
          [at, memberId, JSON.stringify(ids)],
        )
  if (r.changes) ctx.bus.publish({ type: 'notification', memberId, notificationReason: 'read' })
  return r.changes
}

/**
 * Creates "due soon" and "overdue" notifications for assigned members of open,
 * incomplete cards. Dedupe keys include the due timestamp so changing the date re-arms.
 */
export function runDueJob(ctx: Ctx): number {
  const now = ctx.now()
  const soonMs = ctx.config.dueSoonHours * 3600_000
  const horizon = new Date(now.getTime() + soonMs).toISOString()
  const rows = ctx.db.all<{ card_id: string; board_id: string; title: string; due_at: string; member_id: string; board_title: string }>(
    `SELECT c.id AS card_id, c.board_id, c.title, c.due_at, cm.member_id, b.title AS board_title
     FROM cards c
     JOIN lists l ON l.id = c.list_id
     JOIN boards b ON b.id = c.board_id
     JOIN card_members cm ON cm.card_id = c.id
     WHERE c.due_at IS NOT NULL AND c.due_complete = 0 AND c.archived_at IS NULL
       AND l.archived_at IS NULL AND b.archived_at IS NULL AND b.is_template = 0
       AND c.due_at <= ? AND b.workspace_id = ?`,
    [horizon, ctx.workspaceId],
  )
  let created = 0
  for (const r of rows) {
    const overdue = Date.parse(r.due_at) < now.getTime()
    const type: NotificationType = overdue ? 'overdue' : 'due_soon'
    const ok = notify(ctx, {
      memberId: r.member_id,
      type,
      boardId: r.board_id,
      cardId: r.card_id,
      data: { cardTitle: r.title, boardTitle: r.board_title, dueAt: r.due_at },
      dedupeKey: `${type}:${r.card_id}:${r.due_at}`,
    })
    if (ok) created++
  }
  const items = ctx.db.all<{
    item_id: string
    text: string
    due_at: string
    assignee_id: string
    card_id: string
    board_id: string
    title: string
    board_title: string
  }>(
    `SELECT ci.id AS item_id, ci.text, ci.due_at, ci.assignee_id, c.id AS card_id, c.board_id, c.title, b.title AS board_title
     FROM check_items ci
     JOIN checklists cl ON cl.id = ci.checklist_id
     JOIN cards c ON c.id = cl.card_id
     JOIN lists l ON l.id = c.list_id
     JOIN boards b ON b.id = c.board_id
     WHERE ci.due_at IS NOT NULL AND ci.checked = 0 AND ci.assignee_id IS NOT NULL
       AND c.archived_at IS NULL AND l.archived_at IS NULL AND b.archived_at IS NULL AND b.is_template = 0
       AND ci.due_at <= ? AND b.workspace_id = ?`,
    [horizon, ctx.workspaceId],
  )
  for (const r of items) {
    const overdue = Date.parse(r.due_at) < now.getTime()
    const type: NotificationType = overdue ? 'overdue' : 'due_soon'
    const ok = notify(ctx, {
      memberId: r.assignee_id,
      type,
      boardId: r.board_id,
      cardId: r.card_id,
      data: { cardTitle: r.title, boardTitle: r.board_title, dueAt: r.due_at, item: r.text },
      dedupeKey: `${type}:item:${r.item_id}:${r.due_at}`,
    })
    if (ok) created++
  }
  return created
}
