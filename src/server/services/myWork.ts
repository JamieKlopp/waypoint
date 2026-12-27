import type { Ctx } from '../context'
import type { MyWorkItem, MyWorkResponse } from '../../shared/types'
import { visibleBoardsSql } from './permissions'
import type { MemberRow } from './rows'

interface RawMyWorkRow {
  card_id: string
  board_id: string
  board_title: string
  board_color: string
  list_id: string
  list_title: string
  title: string
  start_at: string | null
  due_at: string | null
  due_complete: number
  percent_complete: number
}

/**
 * Returns all non-archived cards assigned to the authenticated user across all accessible
 * non-archived boards, grouped into overdue, dueSoon (next 7 days), upcoming, and noDueDate.
 */
export function getMyWork(ctx: Ctx, member: MemberRow): MyWorkResponse {
  const vis = visibleBoardsSql(ctx, member)
  const rows = ctx.db.all<RawMyWorkRow>(
    `SELECT
       c.id AS card_id,
       b.id AS board_id,
       b.title AS board_title,
       b.color AS board_color,
       l.id AS list_id,
       l.title AS list_title,
       c.title,
       c.start_at,
       c.due_at,
       c.due_complete,
       c.percent_complete
     FROM card_members cm
     JOIN cards c ON c.id = cm.card_id
     JOIN lists l ON l.id = c.list_id
     JOIN boards b ON b.id = c.board_id
     WHERE cm.member_id = $me
       AND c.archived_at IS NULL
       AND l.archived_at IS NULL
       AND b.archived_at IS NULL
       AND ${vis.sql}
     ORDER BY CASE WHEN c.due_at IS NULL THEN 1 ELSE 0 END, c.due_at ASC, c.updated_at DESC`,
    { ...vis.params, me: member.id },
  )

  const cardIds = rows.map((r) => r.card_id)
  const labelsByCard = new Map<string, Array<{ id: string; name: string; color: string }>>()
  if (cardIds.length > 0) {
    const placeholders = cardIds.map(() => '?').join(',')
    const lRows = ctx.db.all<{ card_id: string; id: string; name: string; color: string }>(
      `SELECT cl.card_id, l.id, l.name, l.color
       FROM card_labels cl
       JOIN labels l ON l.id = cl.label_id
       WHERE cl.card_id IN (${placeholders})`,
      cardIds,
    )
    for (const lr of lRows) {
      const list = labelsByCard.get(lr.card_id) ?? []
      list.push({ id: lr.id, name: lr.name, color: lr.color })
      labelsByCard.set(lr.card_id, list)
    }
  }

  const nowMs = ctx.now().getTime()
  const sevenDaysMs = nowMs + 7 * 24 * 60 * 60 * 1000

  const overdue: MyWorkItem[] = []
  const dueSoon: MyWorkItem[] = []
  const upcoming: MyWorkItem[] = []
  const noDueDate: MyWorkItem[] = []

  for (const r of rows) {
    const item: MyWorkItem = {
      cardId: r.card_id,
      boardId: r.board_id,
      boardTitle: r.board_title,
      boardColor: r.board_color,
      listId: r.list_id,
      listTitle: r.list_title,
      title: r.title,
      startAt: r.start_at ?? null,
      dueAt: r.due_at ?? null,
      dueComplete: !!r.due_complete,
      percentComplete: r.percent_complete ?? 0,
      labels: labelsByCard.get(r.card_id) ?? [],
    }
    if (!item.dueAt) {
      noDueDate.push(item)
      continue
    }
    const dueMs = Date.parse(item.dueAt)
    if (Number.isNaN(dueMs)) {
      noDueDate.push(item)
    } else if (!item.dueComplete && dueMs < nowMs) {
      overdue.push(item)
    } else if (!item.dueComplete && dueMs <= sevenDaysMs) {
      dueSoon.push(item)
    } else {
      upcoming.push(item)
    }
  }

  return {
    overdue,
    dueSoon,
    upcoming,
    noDueDate,
    total: rows.length,
  }
}
