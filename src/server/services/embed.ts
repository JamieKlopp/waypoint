import type { Ctx } from '../context'
import type { BoardSnapshot, CardDetail, Member } from '../../shared/types'
import { HttpError, forbidden, notFound } from '../util/errors'
import { randomToken } from '../util/ids'
import { requireBoardAccess } from './permissions'
import { getSnapshot, openBoardBackground } from './boards'
import { getCardDetail, getCardRow } from './cards'
import { openAttachment } from './attachments'
import { listMembers, memberDto } from './members'
import type { BoardRow, MemberRow } from './rows'

/**
 * Read-only board embeds for Miro's "Embed iFrame" widget.
 * A board admin creates a random token for one board. Anyone holding the token can look at that one board
 * (lists, cards, card details, files) without the site password. The token grants nothing else: no other board,
 * no workspace data, no writes. Rotating or revoking the token ends access at once.
 */

export interface EmbedInfo {
  enabled: boolean
  token: string | null
  /** Path relative to the site root, for building the iframe URL. */
  path: string | null
}

function info(boardId: string, token: string | null): EmbedInfo {
  return { enabled: !!token, token, path: token ? `embed/board/${encodeURIComponent(boardId)}?token=${token}` : null }
}

export function getEmbedInfo(ctx: Ctx, member: MemberRow, boardId: string): EmbedInfo {
  const access = requireBoardAccess(ctx, member, boardId, 'admin')
  return info(boardId, access.board.embed_token ?? null)
}

/** Creates a token when the board has none; returns the existing one otherwise. */
export function ensureEmbedToken(ctx: Ctx, member: MemberRow, boardId: string): EmbedInfo {
  const access = requireBoardAccess(ctx, member, boardId, 'admin')
  if (access.board.embed_token) return info(boardId, access.board.embed_token)
  return setToken(ctx, boardId, randomToken())
}

export function rotateEmbedToken(ctx: Ctx, member: MemberRow, boardId: string): EmbedInfo {
  requireBoardAccess(ctx, member, boardId, 'admin')
  return setToken(ctx, boardId, randomToken())
}

export function revokeEmbedToken(ctx: Ctx, member: MemberRow, boardId: string): EmbedInfo {
  requireBoardAccess(ctx, member, boardId, 'admin')
  return setToken(ctx, boardId, null)
}

function setToken(ctx: Ctx, boardId: string, token: string | null): EmbedInfo {
  ctx.db.run('UPDATE boards SET embed_token = ? WHERE id = ? AND workspace_id = ?', [token, boardId, ctx.workspaceId])
  return info(boardId, token)
}

/** Resolves a token to its board. The token must belong to the board named in the URL. */
export function resolveEmbedBoard(ctx: Ctx, token: string | null | undefined, boardId: string): BoardRow {
  if (!token) throw new HttpError(401, 'embed_token_required', 'This embed link needs its token')
  if (token.length < 20 || token.length > 200) throw new HttpError(401, 'embed_token_invalid', 'This embed link is not valid or was revoked')
  const row = ctx.db.get<BoardRow>('SELECT * FROM boards WHERE embed_token = ? AND workspace_id = ?', [token, ctx.workspaceId])
  if (!row) throw new HttpError(401, 'embed_token_invalid', 'This embed link is not valid or was revoked')
  if (row.id !== boardId) throw forbidden('This embed link is for a different board')
  if (row.archived_at) throw forbidden('This board is archived')
  return row
}

/**
 * A stand-in viewer used only to reuse the read paths. It is never stored, never written as an author,
 * and every response built with it is stripped of edit rights below.
 */
function viewer(ctx: Ctx): MemberRow {
  return {
    id: 'mb_embed_viewer',
    workspace_id: ctx.workspaceId,
    username: 'embed',
    display_name: 'Embed viewer',
    initials: 'E',
    email: null,
    color: 'gray',
    role: 'admin',
    external_id: null,
    source_id: null,
    deactivated_at: null,
    created_at: '1970-01-01T00:00:00.000Z',
    status: 'active',
    updated_at: null,
  }
}

export interface EmbedBoardPayload {
  snapshot: BoardSnapshot
  people: Member[]
}

export function embedBoard(ctx: Ctx, board: BoardRow): EmbedBoardPayload {
  const snap = getSnapshot(ctx, viewer(ctx), board.id)
  const ids = new Set<string>(snap.members.map((m) => m.memberId))
  for (const card of snap.cards) for (const id of card.memberIds) ids.add(id)
  const people = listMembers(ctx)
    .filter((m) => ids.has(m.id))
    .map((m) => ({ ...memberDto(m), email: null }))
  return {
    snapshot: {
      ...snap,
      board: { ...snap.board, starred: false, myRole: null, canEdit: false, canAdmin: false },
      templates: [],
      jira: null,
    },
    people,
  }
}

export function embedCard(ctx: Ctx, board: BoardRow, cardId: string): CardDetail {
  const row = getCardRow(ctx, cardId)
  if (row.board_id !== board.id || row.archived_at) throw notFound('Card')
  const detail = getCardDetail(ctx, viewer(ctx), cardId)
  return {
    ...detail,
    activity: [],
    jiraLinks: [],
    links: detail.links.filter((l) => l.card.boardId === board.id),
    backlinks: detail.backlinks.filter((l) => l.card.boardId === board.id),
    board: { ...detail.board, canEdit: false, canAdmin: false },
  }
}

export function openEmbedFile(ctx: Ctx, board: BoardRow, attachmentId: string) {
  const opened = openAttachment(ctx, viewer(ctx), attachmentId)
  if (getCardRow(ctx, opened.row.card_id).board_id !== board.id) throw notFound('File')
  return opened
}

export function openEmbedBackground(ctx: Ctx, board: BoardRow) {
  return openBoardBackground(ctx, viewer(ctx), board.id)
}
