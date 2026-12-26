/** Uncompressed 24-bit BMP. Used for sample covers and tests; no image library required. */
export function encodeBmp(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixelSize = rowSize * height
  const buf = new Uint8Array(54 + pixelSize)
  const view = new DataView(buf.buffer)
  buf[0] = 0x42
  buf[1] = 0x4d
  view.setUint32(2, buf.length, true)
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, width, true)
  view.setInt32(22, height, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  view.setUint32(34, pixelSize, true)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, height - 1 - y)
      const offset = 54 + y * rowSize + x * 3
      buf[offset] = b
      buf[offset + 1] = g
      buf[offset + 2] = r
    }
  }
  return buf
}

/** A small original sketch: paper, a frame, and a diagonal. Not a logo. */
export function sketchBmp(hue: 'spruce' | 'copper' | 'ink' = 'spruce'): Uint8Array {
  const palette = {
    spruce: [15, 110, 86],
    copper: [176, 96, 31],
    ink: [36, 52, 71],
  }[hue]
  const width = 480
  const height = 270
  return encodeBmp(width, height, (x, y) => {
    const paper: [number, number, number] = [244, 239, 230]
    const inFrame = x > 70 && x < 410 && y > 36 && y < 234
    const border = inFrame && (x < 78 || x > 402 || y < 44 || y > 226)
    const bar = y > 150 && y < 168 && x > 110 && x < 300
    const diag = Math.abs(y - (40 + (x - 70) * 0.35)) < 2 && x > 90 && x < 380
    if (border || bar || diag) return palette as [number, number, number]
    if (inFrame) return [255, 252, 247]
    return paper
  })
}
