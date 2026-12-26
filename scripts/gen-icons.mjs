// Regenerates the Waypoint app icons: an indigo map pin on a slate plate.
// "any" icons: rounded plate (radius 22% of width). Maskable + apple-touch: full-bleed square.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const pub = path.resolve(import.meta.dirname, '../src/client/public')

function pin(size, scale) {
  const k = (size * scale) / 48
  const tx = size / 2 - 24 * k
  const ty = size / 2 - 24 * k
  return `<g transform="translate(${tx} ${ty}) scale(${k})"><path d="M24 3c-8.3 0-15 6.6-15 14.8C9 28.6 24 45 24 45s15-16.4 15-27.2C39 9.6 32.3 3 24 3z" fill="#818cf8"/><circle cx="24" cy="18" r="6" fill="#0f172a"/></g>`
}

function svg(size, { rounded, scale }) {
  const r = rounded ? 0.22 * size : 0
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#0f172a"/>${pin(size, scale)}</svg>`
}

const targets = [
  ['icons/icon-192.png', 192, { rounded: true, scale: 0.7 }],
  ['icons/icon-512.png', 512, { rounded: true, scale: 0.7 }],
  ['icons/icon-maskable-512.png', 512, { rounded: false, scale: 0.56 }],
  ['apple-touch-icon.png', 180, { rounded: false, scale: 0.66 }],
  ['favicon-32x32.png', 32, { rounded: true, scale: 0.78 }],
]
fs.mkdirSync(path.join(pub, 'icons'), { recursive: true })
for (const [rel, size, opts] of targets) {
  await sharp(Buffer.from(svg(size, opts))).png().toFile(path.join(pub, rel))
}
// favicon.ico with 16, 32, and 48 px PNG entries
const sizes = [16, 32, 48]
const pngs = []
for (const size of sizes) pngs.push(await sharp(Buffer.from(svg(size, { rounded: true, scale: 0.78 }))).png().toBuffer())
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4)
let offset = header.length
sizes.forEach((size, i) => {
  const o = 6 + 16 * i
  header.writeUInt8(size, o); header.writeUInt8(size, o + 1); header.writeUInt8(0, o + 2); header.writeUInt8(0, o + 3)
  header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6)
  header.writeUInt32LE(pngs[i].length, o + 8); header.writeUInt32LE(offset, o + 12)
  offset += pngs[i].length
})
fs.writeFileSync(path.join(pub, 'favicon.ico'), Buffer.concat([header, ...pngs]))
fs.writeFileSync(path.join(pub, 'favicon.svg'), svg(512, { rounded: true, scale: 0.7 }).replace(' width="512" height="512"', '') + '\n')
console.log('icons written')
