import type { Ctx } from '../context'
import { nowIso } from '../context'
import type { FeedbackItem, FeedbackKind, FeedbackStatus } from '../../shared/types'
import { newId } from '../util/ids'
import { badRequest, forbidden, notFound } from '../util/errors'
import { accessFor, getBoardRow } from './permissions'
import type { Actor } from './rows'
import { notifyFeedbackWebhook } from './feedbackWebhook'

export const FEEDBACK_STATUSES: FeedbackStatus[] = ['open', 'reviewed', 'done', 'declined']
export const FEEDBACK_TITLE_MAX = 200
export const FEEDBACK_DETAILS_MAX = 4000
export const FEEDBACK_NOTE_MAX = 1000
const PAGE_PATH_MAX = 500

interface FeedbackRow {
  id: string
  member_id: string
  kind: FeedbackKind
  title: string
  details: string
  page_path: string | null
  board_id: string | null
  status: FeedbackStatus
  admin_note: string | null
  created_at: string
  updated_at: string
  board_title: string | null
  submitter_name: string
  submitter_email: string | null
  submitter_username: string
}

const SELECT =
  'SELECT f.*, b.title AS board_title, m.display_name AS submitter_name, m.email AS submitter_email,' +
  ' m.username AS submitter_username' +
  ' FROM feedback f' +
  ' JOIN members m ON m.id = f.member_id' +
  ' LEFT JOIN boards b ON b.id = f.board_id'

function toDto(row: FeedbackRow): FeedbackItem {
  return {
    id: row.id,
    memberId: row.member_id,
    kind: row.kind,
    title: row.title,
    details: row.details,
    pagePath: row.page_path,
    boardId: row.board_id,
    boardTitle: row.board_id ? row.board_title : null,
    status: row.status,
    adminNote: row.admin_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submitterName: row.submitter_name,
    submitterEmail: row.submitter_email,
    submitterUsername: row.submitter_username,
  }
}

export function isWorkspaceAdmin(actor: Actor): boolean {
  const m = actor.member
  return m.role === 'admin' && !m.deactivated_at && m.status !== 'suspended'
}

function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw badRequest(label + ' is required')
  const text = value.trim()
  if (!text) throw badRequest(label + ' is required')
  if (text.length > max) throw badRequest(label + ' must be ' + max + ' characters or fewer')
  return text
}

function getRow(ctx: Ctx, id: string): FeedbackRow | undefined {
  return ctx.db.get<FeedbackRow>(SELECT + ' WHERE f.id = ?', [id])
}

export function createFeedback(
  ctx: Ctx,
  actor: Actor,
  input: { kind?: unknown; title?: unknown; details?: unknown; pagePath?: unknown; boardId?: unknown },
): FeedbackItem {
  if (input.kind !== 'bug' && input.kind !== 'feature') throw badRequest('Choose Feature request or Bug report')
  const title = requiredText(input.title, 'Title', FEEDBACK_TITLE_MAX)
  const details = requiredText(input.details, 'Details', FEEDBACK_DETAILS_MAX)
  let pagePath: string | null = null
  if (typeof input.pagePath === 'string') {
    const p = input.pagePath.trim().slice(0, PAGE_PATH_MAX)
    // Only keep a site path, never a full external URL.
    if (p.startsWith('/') && !p.startsWith('//')) pagePath = p
  }
  let boardId: string | null = null
  if (typeof input.boardId === 'string' && input.boardId.trim()) {
    const board = getBoardRow(ctx, input.boardId.trim())
    // Keep the board only if it exists and the submitter can see it.
    if (board && accessFor(ctx, actor.member, board).canView) boardId = board.id
  }
  const id = newId('fb')
  const now = nowIso(ctx)
  ctx.db.run(
    "INSERT INTO feedback (id, member_id, kind, title, details, page_path, board_id, status, admin_note, created_at, updated_at)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)",
    [id, actor.member.id, input.kind, title, details, pagePath, boardId, now, now],
  )
  const item = toDto(getRow(ctx, id)!)
  // Fire-and-forget push so the feedback routine wakes right away; never blocks or fails the submission.
  void notifyFeedbackWebhook({
    event: 'feedback.created',
    id: item.id,
    category: item.kind,
    title: item.title,
    message: item.details,
    boardId: item.boardId,
    submitterName: item.submitterName,
    submitterEmail: item.submitterEmail,
    createdAt: item.createdAt,
  })
  return item
}

/** Admins see every item; everyone else sees only their own. */
export function listFeedback(
  ctx: Ctx,
  actor: Actor,
  filter: { status?: string | null } = {},
): { items: FeedbackItem[]; scope: 'all' | 'mine' } {
  const admin = isWorkspaceAdmin(actor)
  const where: string[] = []
  const params: string[] = []
  if (!admin) {
    where.push('f.member_id = ?')
    params.push(actor.member.id)
  }
  if (filter.status) {
    if (!FEEDBACK_STATUSES.includes(filter.status as FeedbackStatus)) throw badRequest('Unknown feedback status')
    where.push('f.status = ?')
    params.push(filter.status)
  }
  const sql = SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY f.created_at DESC, f.rowid DESC'
  return { items: ctx.db.all<FeedbackRow>(sql, params).map(toDto), scope: admin ? 'all' : 'mine' }
}

export function updateFeedback(
  ctx: Ctx,
  actor: Actor,
  id: string,
  input: { status?: unknown; adminNote?: unknown },
): FeedbackItem {
  if (!isWorkspaceAdmin(actor)) throw forbidden('Only workspace admins can update feedback')
  const row = getRow(ctx, id)
  if (!row) throw notFound('Feedback')
  let status = row.status
  if (input.status !== undefined) {
    if (!FEEDBACK_STATUSES.includes(input.status as FeedbackStatus)) throw badRequest('Unknown feedback status')
    status = input.status as FeedbackStatus
  }
  let note = row.admin_note
  if (input.adminNote !== undefined) {
    if (input.adminNote === null) note = null
    else if (typeof input.adminNote !== 'string') throw badRequest('Note must be text')
    else {
      const trimmed = input.adminNote.trim()
      if (trimmed.length > FEEDBACK_NOTE_MAX) throw badRequest('Note must be ' + FEEDBACK_NOTE_MAX + ' characters or fewer')
      note = trimmed || null
    }
  }
  ctx.db.run('UPDATE feedback SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?', [status, note, nowIso(ctx), id])
  return toDto(getRow(ctx, id)!)
}
