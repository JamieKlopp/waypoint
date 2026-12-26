export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'avif'

export const IMAGE_MIME: Record<ImageType, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

/** Identifies raster image formats from their leading bytes. */
export function sniffImageType(b: Uint8Array): ImageType | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif'
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return 'webp'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp'
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11])
    if (brand === 'avif' || brand === 'avis') return 'avif'
  }
  return null
}

export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const type = sniffImageType(b)
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  try {
    switch (type) {
      case 'png':
        return { width: dv.getUint32(16), height: dv.getUint32(20) }
      case 'gif':
        return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) }
      case 'bmp':
        return { width: dv.getInt32(18, true), height: Math.abs(dv.getInt32(22, true)) }
      case 'webp': {
        const chunk = String.fromCharCode(b[12], b[13], b[14], b[15])
        if (chunk === 'VP8 ') return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff }
        if (chunk === 'VP8L') {
          const bits = dv.getUint32(21, true)
          return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
        }
        if (chunk === 'VP8X') {
          const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16))
          const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16))
          return { width: w, height: h }
        }
        return null
      }
      case 'jpeg': {
        let off = 2
        while (off + 9 < b.length) {
          if (b[off] !== 0xff) {
            off++
            continue
          }
          const marker = b[off + 1]
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            off += 2
            continue
          }
          const len = dv.getUint16(off + 2)
          const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
          if (isSof) return { height: dv.getUint16(off + 5), width: dv.getUint16(off + 7) }
          off += 2 + len
        }
        return null
      }
      default:
        return null
    }
  } catch {
    return null
  }
}
