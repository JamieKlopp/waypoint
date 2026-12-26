import sharp from 'sharp'
import type { Ctx } from './context'
import { isImageMime } from './services/dto'
import type { AttachmentRow } from './services/rows'

/** Uncompressed 24-bit BMP, which the image library does not read on its own. */
function bmpRaw(bytes: Uint8Array): { data: Buffer; width: number; height: number } | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pixelOffset = view.getUint32(10, true)
  const width = view.getInt32(18, true)
  const heightRaw = view.getInt32(22, true)
  const bpp = view.getUint16(28, true)
  const height = Math.abs(heightRaw)
  if (bpp !== 24 || width < 1 || height < 1 || width > 8000 || height > 8000) return null
  const rowSize = Math.ceil((width * 3) / 4) * 4
  if (pixelOffset + rowSize * height > bytes.length) return null
  const data = Buffer.alloc(width * height * 3)
  const bottomUp = heightRaw > 0
  for (let y = 0; y < height; y++) {
    const srcY = bottomUp ? height - 1 - y : y
    for (let x = 0; x < width; x++) {
      const src = pixelOffset + srcY * rowSize + x * 3
      const dst = (y * width + x) * 3
      data[dst] = bytes[src + 2]
      data[dst + 1] = bytes[src + 1]
      data[dst + 2] = bytes[src]
    }
  }
  return { data, width, height }
}

/** Downscales a raster image to a JPEG. Returns null when the bytes are not a readable image. */
export async function toJpeg(
  bytes: Uint8Array,
  maxEdge: number,
  quality: number,
): Promise<{ bytes: Buffer; width: number; height: number } | null> {
  try {
    const bmp = bmpRaw(bytes)
    const image = (bmp
      ? sharp(bmp.data, { raw: { width: bmp.width, height: bmp.height, channels: 3 }, limitInputPixels: 40_000_000 })
      : sharp(bytes, { animated: false, limitInputPixels: 40_000_000, failOn: 'none' })
    ).rotate()
    const meta = await image.metadata()
    if (!meta.width || !meta.height) return null
    const out = await image
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality })
      .toBuffer({ resolveWithObject: true })
    return { bytes: out.data, width: out.info.width, height: out.info.height }
  } catch {
    return null
  }
}

/** Writes a board-card thumbnail and records its storage key. Failures leave the original file in place. */
export async function writeAttachmentThumb(ctx: Ctx, row: AttachmentRow, bytes: Uint8Array): Promise<string | null> {
  if (!isImageMime(row.mime_type)) return null
  const thumb = await toJpeg(bytes, 480, 72)
  if (!thumb) return null
  const key = await ctx.storage.save(thumb.bytes, 'jpg', ctx.now())
  ctx.db.run('UPDATE attachments SET thumb_key = ? WHERE id = ?', [key, row.id])
  row.thumb_key = key
  return key
}

export async function resolveThumb(
  ctx: Ctx,
  row: AttachmentRow,
): Promise<{ absolutePath: string; mime: string; name: string }> {
  if (!row.storage_key) throw new Error('missing file')
  if (row.thumb_key && ctx.storage.exists(row.thumb_key)) {
    return { absolutePath: ctx.storage.resolve(row.thumb_key), mime: 'image/jpeg', name: 'preview.jpg' }
  }
  if (isImageMime(row.mime_type) && ctx.storage.exists(row.storage_key)) {
    const { readFile } = await import('node:fs/promises')
    const bytes = new Uint8Array(await readFile(ctx.storage.resolve(row.storage_key)))
    const key = await writeAttachmentThumb(ctx, row, bytes)
    if (key) return { absolutePath: ctx.storage.resolve(key), mime: 'image/jpeg', name: 'preview.jpg' }
  }
  return {
    absolutePath: ctx.storage.resolve(row.storage_key),
    mime: row.mime_type || 'application/octet-stream',
    name: row.name,
  }
}
