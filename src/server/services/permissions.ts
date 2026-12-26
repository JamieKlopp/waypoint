import type { Ctx } from '../context'
import type { Role } from '../../shared/types'
import { forbidden, notFound } from '../util/errors'
import type { BoardRow, MemberRow } from './rows'

export interface BoardAccess {
  board: BoardRow
  boardRole: Role | null
  canView: boolean
  canEdit: boolean
  canAdmin: boolean
}

/**
 * Workspace admins can see and manage every board. Workspace-visible boards are open
 * to every workspace member. Private boards are limited to their board members.
 * Archived boards are read-only until restored. Observers (workspace or board) are read-only.
 */
export function accessFor(ctx: Ctx, member: MemberRow, board: BoardRow): BoardAccess {
  const bm = ctx.db.get<{ role: Role }>('SELECT role FROM board_members WHERE board_id = ? AND member_id = ?', [
    board.id,
    member.id,
  ])
  const isWsAdmin = member.role === 'admin'
  const boardRole = bm?.role ?? null
  const canView = board.workspace_id === ctx.workspaceId && (isWsAdmin || !!bm || board.visibility === 'workspace')
  const canAdmin = canView && (isWsAdmin || boardRole === 'admin')
  // Observers are read-only: a board observer on that board, a workspace observer on every board
  // where they have not been given an explicit board member or board admin role.
  const readOnly = boardRole === 'observer' || (member.role === 'observer' && boardRole !== 'admin' && boardRole !== 'member')
  const canEdit = canView && !board.archived_at && (canAdmin || !readOnly)
  return { board, boardRole, canView, canEdit, canAdmin }
}

export function getBoardRow(ctx: Ctx, boardId: string): BoardRow | undefined {
  return ctx.db.get<BoardRow>('SELECT * FROM boards WHERE id = ? AND workspace_id = ?', [boardId, ctx.workspaceId])
}

export function requireBoardAccess(
  ctx: Ctx,
  member: MemberRow,
  boardId: string,
  level: 'view' | 'edit' | 'admin',
): BoardAccess {
  const board = getBoardRow(ctx, boardId)
  if (!board) throw notFound('Board')
  const access = accessFor(ctx, member, board)
  if (!access.canView) throw notFound('Board')
  if (level === 'edit' && !access.canEdit) {
    throw forbidden(board.archived_at ? 'This board is archived. Restore it to make changes.' : undefined)
  }
  if (level === 'admin' && !access.canAdmin) throw forbidden('Only board admins can do that')
  return access
}

/** SQL fragment restricting a `boards b` alias to boards the member can view. */
export function visibleBoardsSql(
  ctx: Ctx,
  member: MemberRow,
): { sql: string; params: Record<string, string | number> } {
  if (member.role === 'admin') return { sql: 'b.workspace_id = $vb_ws', params: { vb_ws: ctx.workspaceId } }
  return {
    sql: `b.workspace_id = $vb_ws AND (b.visibility = 'workspace' OR EXISTS (
      SELECT 1 FROM board_members vbm WHERE vbm.board_id = b.id AND vbm.member_id = $vb_member))`,
    params: { vb_ws: ctx.workspaceId, vb_member: member.id },
  }
}
