import type { Ctx } from '../context'
import type { ActivityEntry } from '../../shared/types'

export interface LogInput {
  boardId: string
  cardId?: string | null
  memberId?: string | null
  actorName?: string | null
  type: string
  data?: Record<string, unknown>
  at?: string
}

export function logActivity(ctx: Ctx, input: LogInput): number {
  const at = input.at ?? ctx.now().toISOString()
  const r = ctx.db.run(
    `INSERT INTO activity (board_id, card_id, member_id, actor_name, type, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.boardId,
      input.cardId ?? null,
      input.memberId ?? null,
      input.actorName ?? null,
      input.type,
      JSON.stringify(input.data ?? {}),
      at,
    ],
  )
  ctx.db.run('UPDATE boards SET activity_at = MAX(activity_at, ?) WHERE id = ?', [at, input.boardId])
  return r.lastId
}

interface ActivityRow {
  id: number
  board_id: string
  card_id: string | null
  member_id: string | null
  actor_name: string | null
  type: string
  data: string
  created_at: string
}

export function activityDto(r: ActivityRow): ActivityEntry {
  let data: Record<string, unknown> = {}
  try {
    data = JSON.parse(r.data)
  } catch {
    /* keep empty */
  }
  return {
    id: r.id,
    boardId: r.board_id,
    cardId: r.card_id,
    memberId: r.member_id,
    actorName: r.actor_name,
    type: r.type,
    data,
    createdAt: r.created_at,
  }
}

export function boardActivity(ctx: Ctx, boardId: string, opts: { before?: number; limit?: number } = {}): ActivityEntry[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
  const rows = ctx.db.all<ActivityRow>(
    `SELECT * FROM activity WHERE board_id = ? ${opts.before ? 'AND id < ?' : ''}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    opts.before ? [boardId, opts.before, limit] : [boardId, limit],
  )
  return rows.map(activityDto)
}

export function cardActivity(ctx: Ctx, cardId: string, limit = 100): ActivityEntry[] {
  return ctx.db
    .all<ActivityRow>(
      `SELECT * FROM activity WHERE card_id = ? AND type != 'comment_added' ORDER BY created_at DESC, id DESC LIMIT ?`,
      [cardId, limit],
    )
    .map(activityDto)
}
