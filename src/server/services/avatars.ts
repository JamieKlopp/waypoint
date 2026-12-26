import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import type { Ctx } from '../context'
import { nowIso } from '../context'
import { randomId } from '../util/ids'
import { badRequest, forbidden, notFound } from '../util/errors'
import type { Actor, MemberRow } from './rows'
import { requireMember } from './members'

export const AVATAR_MAX_BYTES = 25 * 1024 * 1024
const AVATAR_EDGE = 512
/** Longest side kept for the stored uncropped original. */
const ORIGINAL_MAX_EDGE = 2048
const KEY_RE = /^mb_[a-z0-9]{6,32}-[a-z0-9]{10}\.(jpg|png|gif|webp)$/

export type AvatarKind = 'jpg' | 'png' | 'gif' | 'webp'

/** Identifies PNG, JPEG, GIF and WebP by their magic bytes. Anything else (SVG, HTML, executables, text) returns null. */
export function sniffImage(bytes: Uint8Array): AvatarKind | null {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  return null
}

export function avatarsDir(ctx: Ctx): string {
  return path.join(ctx.config.dataDir, 'avatars')
}

function assertCanEditAvatar(actor: Actor, id: string): void {
  if (actor.member.id !== id && actor.member.role !== 'admin') throw forbidden('You can only change your own profile picture')
}

async function removeFile(ctx: Ctx, key: string | null | undefined): Promise<void> {
  if (!key || !KEY_RE.test(key)) return
  try {
    await fsp.unlink(path.join(avatarsDir(ctx), key))
  } catch {
    /* already gone */
  }
}

/** Crop settings saved with a profile picture, in the crop editor's own model. */
export interface AvatarCrop {
  zoom: number
  panX: number
  panY: number
  /** Stage size (CSS px) the pan offsets were measured in, so they can be rescaled on reopen. */
  view: number
}

export interface AvatarUploadOptions {
  /** The uncropped photo the user picked. Present only when a new photo is uploaded. */
  original?: Uint8Array | null
  /** Crop settings as a JSON string from the editor. */
  crop?: string | null
  /** True when the user re-adjusted the existing picture (keep the stored original). */
  recrop?: boolean
}

function parseCrop(raw: string | null | undefined): AvatarCrop | null {
  if (raw == null || raw === '') return null
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    throw badRequest('Crop settings are not valid')
  }
  if (!obj || typeof obj !== 'object') throw badRequest('Crop settings are not valid')
  const o = obj as Record<string, unknown>
  const zoom = Number(o.zoom)
  const panX = Number(o.panX)
  const panY = Number(o.panY)
  const view = o.view == null ? 300 : Number(o.view)
  if (![zoom, panX, panY, view].every((n) => Number.isFinite(n))) throw badRequest('Crop settings are not valid')
  if (zoom < 1 || zoom > 4) throw badRequest('Crop settings are not valid')
  if (!(view > 0) || view > 10000) throw badRequest('Crop settings are not valid')
  if (Math.abs(panX) > 100000 || Math.abs(panY) > 100000) throw badRequest('Crop settings are not valid')
  return { zoom, panX, panY, view }
}

function readCrop(raw: string | null | undefined): AvatarCrop | null {
  if (!raw) return null
  try {
    return parseCrop(raw)
  } catch {
    return null
  }
}

function checkUpload(bytes: Uint8Array): void {
  if (bytes.length === 0) throw badRequest('Choose an image file')
  if (bytes.length > AVATAR_MAX_BYTES) throw badRequest('Profile pictures must be 25 MB or smaller')
  if (!sniffImage(bytes)) throw badRequest('Profile pictures must be PNG, JPEG, WebP or GIF images')
}

async function renderSquare(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await sharp(bytes, { animated: false, limitInputPixels: 40_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: AVATAR_EDGE, height: AVATAR_EDGE, fit: 'cover', position: 'attention' })
      .webp({ quality: 86 })
      .toBuffer()
  } catch {
    throw badRequest('That image could not be read. Try a different PNG, JPEG, WebP or GIF file.')
  }
}

/** Re-encodes the uncropped photo, keeping its aspect ratio and bounding the longest side. */
async function renderOriginal(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await sharp(bytes, { animated: false, limitInputPixels: 40_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: ORIGINAL_MAX_EDGE, height: ORIGINAL_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer()
  } catch {
    throw badRequest('That image could not be read. Try a different PNG, JPEG, WebP or GIF file.')
  }
}

async function writeAvatarFile(ctx: Ctx, id: string, data: Buffer): Promise<string> {
  const dir = avatarsDir(ctx)
  await fsp.mkdir(dir, { recursive: true })
  const key = id + '-' + randomId(10) + '.webp'
  await fsp.writeFile(path.join(dir, key), data, { flag: 'wx' })
  return key
}

type AvatarKeys = { avatar_key: string | null; avatar_original_key: string | null }

function avatarKeys(ctx: Ctx, id: string): AvatarKeys {
  return (
    ctx.db.get<AvatarKeys>('SELECT avatar_key, avatar_original_key FROM members WHERE id = ?', [id]) ?? {
      avatar_key: null,
      avatar_original_key: null,
    }
  )
}

/**
 * Stores a profile picture. The upload must be a real PNG, JPEG, GIF or WebP (checked by magic bytes
 * and by decoding it); the displayed picture is re-encoded to a 512px square WebP, which also strips metadata.
 *
 * When the client also sends the uncropped photo (`original`), that photo is kept too, bounded to
 * 2048px on its longest side, together with the crop settings, so "Adjust picture" can reopen the
 * full photo later. A re-adjust (`recrop`) replaces only the displayed square and the crop settings.
 * A plain upload with neither (older open tabs) replaces the picture and drops any stored original.
 */
export async function setAvatar(
  ctx: Ctx,
  actor: Actor,
  id: string,
  bytes: Uint8Array,
  claimedType?: string,
  opts: AvatarUploadOptions = {},
): Promise<MemberRow> {
  const target = requireMember(ctx, id)
  assertCanEditAvatar(actor, id)
  void claimedType
  checkUpload(bytes)
  const crop = parseCrop(opts.crop)
  const hasOriginal = !!opts.original && opts.original.length > 0
  if (hasOriginal) checkUpload(opts.original!)
  const square = await renderSquare(bytes)
  const originalOut = hasOriginal ? await renderOriginal(opts.original!) : null

  const before = avatarKeys(ctx, id)
  const key = await writeAvatarFile(ctx, id, square)
  let originalKey: string | null
  if (originalOut) originalKey = await writeAvatarFile(ctx, id, originalOut)
  else if (opts.recrop) originalKey = before.avatar_original_key
  else originalKey = null
  const cropJson = crop && (originalOut || opts.recrop) ? JSON.stringify(crop) : null

  ctx.db.run('UPDATE members SET avatar_key = ?, avatar_original_key = ?, avatar_crop_json = ?, updated_at = ? WHERE id = ?', [
    key,
    originalKey,
    cropJson,
    nowIso(ctx),
    id,
  ])
  for (const old of [before.avatar_key, before.avatar_original_key]) {
    if (old && old !== key && old !== originalKey) await removeFile(ctx, old)
  }
  ctx.bus.publish({ type: 'members' })
  return requireMember(ctx, id)
}

export async function clearAvatar(ctx: Ctx, actor: Actor, id: string): Promise<MemberRow> {
  const target = requireMember(ctx, id)
  assertCanEditAvatar(actor, id)
  const before = avatarKeys(ctx, id)
  ctx.db.run('UPDATE members SET avatar_key = NULL, avatar_original_key = NULL, avatar_crop_json = NULL, updated_at = ? WHERE id = ?', [nowIso(ctx), id])
  await removeFile(ctx, before.avatar_key ?? target.avatar_key)
  if (before.avatar_original_key !== before.avatar_key) await removeFile(ctx, before.avatar_original_key)
  ctx.bus.publish({ type: 'members' })
  return requireMember(ctx, id)
}

export function openAvatar(ctx: Ctx, id: string): { absolutePath: string; mime: string } {
  const row = ctx.db.get<{ avatar_key: string | null }>('SELECT avatar_key FROM members WHERE id = ? AND workspace_id = ?', [id, ctx.workspaceId])
  const key = row?.avatar_key
  if (!key || !KEY_RE.test(key)) throw notFound('Profile picture')
  const absolutePath = path.join(avatarsDir(ctx), key)
  if (!fs.existsSync(absolutePath)) throw notFound('Profile picture')
  const ext = key.split('.').pop()
  const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'jpg' ? 'image/jpeg' : 'image/webp'
  return { absolutePath, mime }
}

function fileFor(ctx: Ctx, key: string | null | undefined): { absolutePath: string; mime: string } | null {
  if (!key || !KEY_RE.test(key)) return null
  const absolutePath = path.join(avatarsDir(ctx), key)
  if (!fs.existsSync(absolutePath)) return null
  const ext = key.split('.').pop()
  const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'jpg' ? 'image/jpeg' : 'image/webp'
  return { absolutePath, mime }
}

/**
 * The uncropped photo behind a member's picture, for re-editing. Only the member themself or an admin
 * may read it, because it can show parts that were cropped out. Older pictures without a stored
 * original fall back to the displayed square.
 */
export function openAvatarOriginal(ctx: Ctx, actor: Actor, id: string): { absolutePath: string; mime: string } {
  requireMember(ctx, id)
  assertCanEditAvatar(actor, id)
  const row = ctx.db.get<{ avatar_key: string | null; avatar_original_key: string | null }>(
    'SELECT avatar_key, avatar_original_key FROM members WHERE id = ? AND workspace_id = ?',
    [id, ctx.workspaceId],
  )
  const found = fileFor(ctx, row?.avatar_original_key) ?? fileFor(ctx, row?.avatar_key)
  if (!found) throw notFound('Profile picture')
  return found
}

/** What the crop editor needs to reopen a member's picture: where to load it from and the saved crop. */
export function avatarEditInfo(ctx: Ctx, actor: Actor, id: string): { imageUrl: string; hasOriginal: boolean; crop: AvatarCrop | null } {
  requireMember(ctx, id)
  assertCanEditAvatar(actor, id)
  const row = ctx.db.get<{ avatar_key: string | null; avatar_original_key: string | null; avatar_crop_json: string | null }>(
    'SELECT avatar_key, avatar_original_key, avatar_crop_json FROM members WHERE id = ?',
    [id],
  )
  if (!row?.avatar_key) throw notFound('Profile picture')
  const original = fileFor(ctx, row.avatar_original_key)
  const version = (original ? row.avatar_original_key! : row.avatar_key).replace(/[^a-z0-9]/gi, '').slice(-12)
  return {
    imageUrl: 'api/members/' + encodeURIComponent(id) + '/avatar-original?v=' + version,
    hasOriginal: !!original,
    crop: original ? readCrop(row.avatar_crop_json) : null,
  }
}
