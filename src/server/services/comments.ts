import type { Ctx } from '../context'
import type { Comment } from '../../shared/types'
import { newId } from '../util/ids'
import { badRequest, forbidden, notFound } from '../util/errors'
import { logActivity } from './activity'
import { cardRef, cardWithAccess, commentDto } from './cards'
import { notify, notifyMentions } from './notifications'
import type { Actor, CommentRow } from './rows'

function excerpt(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 280 ? clean.slice(0, 279) + '…' : clean
}

function cleanBody(raw: string): string {
  const body = raw.replace(/\r\n/g, '\n').trim().slice(0, 20000)
  if (!body) throw badRequest('Comment text is required')
  return body
}

function getComment(ctx: Ctx, id: string): CommentRow {
  const row = ctx.db.get<CommentRow>('SELECT * FROM comments WHERE id = ?', [id])
  if (!row) throw notFound('Comment')
  return row
}

function canEdit(actor: Actor, comment: CommentRow, canAdmin: boolean): boolean {
  if (actor.member.role === 'admin' || canAdmin) return true
  return !!comment.member_id && comment.member_id === actor.member.id
}

/**
 * Resolves the thread a reply belongs to. The parent must be a comment on the same card.
 * Replying to a reply is flattened to that reply's top-level parent, so threads stay one level deep.
 */
function resolveThreadRoot(ctx: Ctx, cardId: string, parentCommentId: string): string {
  let current = ctx.db.get<CommentRow>('SELECT * FROM comments WHERE id = ?', [parentCommentId])
  if (!current || current.card_id !== cardId) throw badRequest('The comment you are replying to is not on this card')
  const seen = new Set<string>([current.id])
  while (current.parent_comment_id) {
    const up: CommentRow | undefined = ctx.db.get<CommentRow>('SELECT * FROM comments WHERE id = ?', [current.parent_comment_id])
    if (!up || up.card_id !== cardId || seen.has(up.id)) break
    seen.add(up.id)
    current = up
  }
  return current.id
}

export function addComment(
  ctx: Ctx,
  actor: Actor,
  cardId: string,
  bodyRaw: string,
  parentCommentId: string | null = null,
): Comment {
  const { card, access } = cardWithAccess(ctx, actor.member, cardId, 'edit')
  const body = cleanBody(bodyRaw)
  const parentId = parentCommentId ? resolveThreadRoot(ctx, cardId, parentCommentId) : null
  const at = ctx.now().toISOString()
  const row = ctx.db.tx(() => {
    const comment: CommentRow = {
      id: newId('cm'),
      card_id: cardId,
      member_id: actor.member.id,
      author_name: actor.member.display_name,
      body,
      source_id: null,
      created_at: at,
      edited_at: null,
      parent_comment_id: parentId,
    }
    ctx.db.run(
      `INSERT INTO comments (id, card_id, member_id, author_name, body, parent_comment_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [comment.id, cardId, comment.member_id, comment.author_name, body, parentId, at],
    )
    ctx.db.run('UPDATE cards SET updated_at = ? WHERE id = ?', [at, cardId])
    logActivity(ctx, {
      boardId: card.board_id,
      cardId,
      memberId: actor.member.id,
      type: 'comment_added',
      data: { card: cardRef(card), body: excerpt(body) },
    })
    const mentioned = new Set(
      notifyMentions(ctx, { text: body, actor: actor.member, card, boardTitle: access.board.title }),
    )
    const assignees = ctx.db.all<{ member_id: string }>('SELECT member_id FROM card_members WHERE card_id = ?', [cardId])
    for (const a of assignees) {
      if (mentioned.has(a.member_id)) continue
      notify(ctx, {
        memberId: a.member_id,
        type: 'comment',
        boardId: card.board_id,
        cardId,
        actorId: actor.member.id,
        data: { cardTitle: card.title, boardTitle: access.board.title, excerpt: body.slice(0, 160) },
      })
    }
    return comment
  })
  ctx.bus.publish({ type: 'board', boardId: card.board_id, cardId, clientId: actor.clientId })
  return commentDto(row)
}

export function editComment(ctx: Ctx, actor: Actor, commentId: string, bodyRaw: string): Comment {
  const existing = getComment(ctx, commentId)
  const { card, access } = cardWithAccess(ctx, actor.member, existing.card_id, 'edit')
  if (!canEdit(actor, existing, access.canAdmin)) throw forbidden('You can only edit your own comments')
  const body = cleanBody(bodyRaw)
  if (body === existing.body) return commentDto(existing)
  const at = ctx.now().toISOString()
  ctx.db.tx(() => {
    ctx.db.run('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?', [body, at, commentId])
    ctx.db.run('UPDATE cards SET updated_at = ? WHERE id = ?', [at, card.id])
    logActivity(ctx, {
      boardId: card.board_id,
      cardId: card.id,
      memberId: actor.member.id,
      type: 'comment_edited',
      data: { card: cardRef(card), before: excerpt(existing.body), after: excerpt(body) },
    })
    notifyMentions(ctx, {
      text: body,
      previousText: existing.body,
      actor: actor.member,
      card,
      boardTitle: access.board.title,
    })
  })
  ctx.bus.publish({ type: 'board', boardId: card.board_id, cardId: card.id, clientId: actor.clientId })
  return commentDto(getComment(ctx, commentId))
}

export function deleteComment(ctx: Ctx, actor: Actor, commentId: string): void {
  const existing = getComment(ctx, commentId)
  const { card, access } = cardWithAccess(ctx, actor.member, existing.card_id, 'edit')
  if (!canEdit(actor, existing, access.canAdmin)) throw forbidden('You can only remove your own comments')
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM comments WHERE id = ?', [commentId])
    ctx.db.run('UPDATE cards SET updated_at = ? WHERE id = ?', [ctx.now().toISOString(), card.id])
    logActivity(ctx, {
      boardId: card.board_id,
      cardId: card.id,
      memberId: actor.member.id,
      type: 'comment_deleted',
      data: { card: cardRef(card), body: excerpt(existing.body) },
    })
  })
  ctx.bus.publish({ type: 'board', boardId: card.board_id, cardId: card.id, clientId: actor.clientId })
}
