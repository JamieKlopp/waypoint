import type { Ctx } from '../context'
import type { RollupResponse, StageKey } from '../../shared/types'
import { STAGE_DEFS, stageForListTitle, stageTitle } from '../../shared/stages'
import { buildCardSummaries } from './dto'
import { visibleBoardsSql } from './permissions'
import type { CardRow, MemberRow } from './rows'

const PER_COLUMN = 40

interface Joined extends CardRow {
  board_title: string
  board_color: string
  list_title: string
}

export function rollup(ctx: Ctx, member: MemberRow, boardId?: string): RollupResponse {
  const vis = visibleBoardsSql(ctx, member)
  const params: Record<string, string | number> = { ...vis.params }
  let boardSql = ''
  if (boardId) {
    boardSql = ' AND b.id = $board'
    params.board = boardId
  }
  const rows = ctx.db.all<Joined>(
    `SELECT c.*, b.title AS board_title, b.color AS board_color, l.title AS list_title
     FROM cards c
     JOIN lists l ON l.id = c.list_id
     JOIN boards b ON b.id = c.board_id
     WHERE ${vis.sql} AND b.archived_at IS NULL AND b.is_template = 0
       AND c.archived_at IS NULL AND l.archived_at IS NULL ${boardSql}
     ORDER BY (c.due_at IS NULL OR c.due_complete = 1), c.due_at, c.updated_at DESC`,
    params,
  )
  const summaries = buildCardSummaries(ctx, rows)
  const groups = new Map<StageKey | 'other', Array<{ row: Joined; index: number }>>()
  rows.forEach((row, index) => {
    const key = stageForListTitle(row.list_title) ?? 'other'
    const arr = groups.get(key) ?? []
    arr.push({ row, index })
    groups.set(key, arr)
  })
  const order: Array<StageKey | 'other'> = [...STAGE_DEFS.map((s) => s.key), 'other']
  const columns = order
    .filter((key) => key !== 'other' || (groups.get('other')?.length ?? 0) > 0)
    .map((key) => {
      const all = groups.get(key) ?? []
      const shown = all.slice(0, PER_COLUMN)
      return {
        stage: key,
        title: stageTitle(key),
        total: all.length,
        cards: shown.map(({ row, index }) => ({
          card: summaries[index],
          boardTitle: row.board_title,
          boardColor: row.board_color,
          listTitle: row.list_title,
        })),
      }
    })
  const boards = ctx.db.all<{ id: string; title: string; color: string }>(
    `SELECT b.id, b.title, b.color FROM boards b
     WHERE ${vis.sql} AND b.archived_at IS NULL AND b.is_template = 0
     ORDER BY b.title COLLATE NOCASE`,
    vis.params,
  )
  return { columns, boards }
}
