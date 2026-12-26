import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import type { Ctx } from '../context'
import { randomId } from '../util/ids'
import { badRequest, forbidden, notFound } from '../util/errors'
import type { Actor, BoardRow } from './rows'
import { requireBoardAccess } from './permissions'
import { sniffImage } from './avatars'

export const THUMBNAIL_MAX_BYTES = 25 * 1024 * 1024
const THUMB_WIDTH = 960
const THUMB_HEIGHT = 540
const KEY_RE = /^bd_[a-z0-9]{6,32}-[a-z0-9]{10}\.webp$/

export function boardThumbnailsDir(ctx: Ctx): string {
  return path.join(ctx.config.dataDir, 'board-thumbnails')
}

async function removeFile(ctx: Ctx, key: string | null | undefined): Promise<void> {
  if (!key || !KEY_RE.test(key)) return
  // A copied board may share the file; only delete it once no board points at it.
  const used = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM boards WHERE thumbnail_key = ?', [key])?.n ?? 0
  if (used > 0) return
  try {
    await fsp.unlink(path.join(boardThumbnailsDir(ctx), key))
  } catch {
    /* already gone */
  }
}

function publishThumbnailChange(ctx: Ctx, actor: Actor, boardId: string): void {
  ctx.bus.publish({ type: 'board', boardId, clientId: actor.clientId })
  ctx.bus.publish({ type: 'boards', boardId, clientId: actor.clientId })
}

function thumbnailKeyOf(board: BoardRow): string | null {
  return board.thumbnail_key ?? null
}

/**
 * Stores a board's Home page photo thumbnail. Board admins only. The upload must be a real PNG, JPEG, GIF or WebP
 * (checked by magic bytes and by decoding it); it is re-encoded to a 960x540 WebP, which also strips metadata.
 */
export async function setBoardThumbnail(ctx: Ctx, actor: Actor, boardId: string, bytes: Uint8Array): Promise<void> {
  const access = requireBoardAccess(ctx, actor.member, boardId, 'admin')
  if (access.board.archived_at) throw forbidden('Restore the board before changing its thumbnail')
  if (bytes.length === 0) throw badRequest('Choose an image file')
  if (bytes.length > THUMBNAIL_MAX_BYTES) throw badRequest('Board thumbnails must be 25 MB or smaller')
  if (!sniffImage(bytes)) throw badRequest('Board thumbnails must be PNG, JPEG, WebP or GIF images')
  let out: Buffer
  try {
    out = await sharp(bytes, { animated: false, limitInputPixels: 40_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: THUMB_WIDTH, height: THUMB_HEIGHT, fit: 'cover', position: 'attention' })
      .webp({ quality: 84 })
      .toBuffer()
  } catch {
    throw badRequest('That image could not be read. Try a different PNG, JPEG, WebP or GIF file.')
  }
  const dir = boardThumbnailsDir(ctx)
  await fsp.mkdir(dir, { recursive: true })
  const key = access.board.id + '-' + randomId(10) + '.webp'
  await fsp.writeFile(path.join(dir, key), out, { flag: 'wx' })
  const previous = thumbnailKeyOf(access.board)
  ctx.db.run('UPDATE boards SET thumbnail_key = ?, updated_at = ? WHERE id = ?', [key, ctx.now().toISOString(), boardId])
  await removeFile(ctx, previous)
  publishThumbnailChange(ctx, actor, boardId)
}

export const THUMBNAIL_URL_MAX_LENGTH = 2048
const LINK_PREFIX = 'url:'

/** True when a stored thumbnail key points at a linked external image rather than a local file. */
export function isLinkedThumbnailKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && key.startsWith(LINK_PREFIX)
}

/** The external image URL stored in a linked thumbnail key, or null. */
export function linkedThumbnailUrl(key: string | null | undefined): string | null {
  if (!isLinkedThumbnailKey(key)) return null
  const url = (key as string).slice(LINK_PREFIX.length)
  return /^https?:\/\//i.test(url) ? url : null
}

/**
 * Checks a linked thumbnail URL. Only absolute http:// or https:// URLs up to 2048 characters are accepted;
 * javascript:, data:, file:, blob:, relative paths, empty strings and malformed URLs are rejected.
 */
export function normalizeThumbnailUrl(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('Enter an image URL starting with https://')
  const text = value.trim()
  if (!text) throw badRequest('Enter an image URL starting with https://')
  if (text.length > THUMBNAIL_URL_MAX_LENGTH) throw badRequest('Image URLs must be 2048 characters or shorter')
  if (/[\u0000-\u0020\u007f]/.test(text)) throw badRequest('That image URL is not valid')
  if (!/^https?:\/\//i.test(text)) throw badRequest('Image URLs must start with https:// or http://')
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw badRequest('That image URL is not valid')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw badRequest('Image URLs must start with https:// or http://')
  if (!parsed.hostname) throw badRequest('That image URL is not valid')
  return text
}

/** Sets a board's thumbnail to a linked image URL. Same guards as an upload: board admins, non-archived boards. */
export async function setBoardThumbnailUrl(ctx: Ctx, actor: Actor, boardId: string, value: unknown): Promise<void> {
  const access = requireBoardAccess(ctx, actor.member, boardId, 'admin')
  if (access.board.archived_at) throw forbidden('Restore the board before changing its thumbnail')
  const url = normalizeThumbnailUrl(value)
  const previous = thumbnailKeyOf(access.board)
  const key = LINK_PREFIX + url
  if (previous === key) return
  ctx.db.run('UPDATE boards SET thumbnail_key = ?, updated_at = ? WHERE id = ?', [key, ctx.now().toISOString(), boardId])
  await removeFile(ctx, previous)
  publishThumbnailChange(ctx, actor, boardId)
}

export async function clearBoardThumbnail(ctx: Ctx, actor: Actor, boardId: string): Promise<void> {
  const access = requireBoardAccess(ctx, actor.member, boardId, 'admin')
  if (access.board.archived_at) throw forbidden('Restore the board before changing its thumbnail')
  const previous = thumbnailKeyOf(access.board)
  if (!previous) return
  ctx.db.run('UPDATE boards SET thumbnail_key = NULL, updated_at = ? WHERE id = ?', [ctx.now().toISOString(), boardId])
  await removeFile(ctx, previous)
  publishThumbnailChange(ctx, actor, boardId)
}

/** Removes a deleted board's thumbnail file when nothing else uses it. Call after the board row is gone. */
export async function purgeBoardThumbnail(ctx: Ctx, key: string | null | undefined): Promise<void> {
  await removeFile(ctx, key)
}

export function openBoardThumbnail(ctx: Ctx, member: Actor['member'], boardId: string): { absolutePath: string; mime: string } {
  const access = requireBoardAccess(ctx, member, boardId, 'view')
  const key = thumbnailKeyOf(access.board)
  if (!key || !KEY_RE.test(key)) throw notFound('Board thumbnail')
  const absolutePath = path.join(boardThumbnailsDir(ctx), key)
  if (!fs.existsSync(absolutePath)) throw notFound('Board thumbnail')
  return { absolutePath, mime: 'image/webp' }
}
