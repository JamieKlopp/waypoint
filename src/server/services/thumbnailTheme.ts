import fs from 'node:fs'
import dns from 'node:dns/promises'
import net from 'node:net'
import path from 'node:path'
import sharp from 'sharp'
import type { Ctx } from '../context'
import { THEME_TOKEN_KEYS, type ThemeTokens } from '../../shared/customTheme'
import { boardThumbnailsDir, isLinkedThumbnailKey } from './boardThumbnails'

/**
 * "Match thumbnail" board theme: a full 25-token palette derived from the board's uploaded or pasted
 * Home page thumbnail. Tokens are cached in memory by thumbnail_key, so replacing or removing the
 * thumbnail (which changes the key) refreshes the palette on the next load. No database change needed.
 */

export const THUMBNAIL_THEME_KEY = 'thumbnail'
export const BACKGROUND_THEME_KEY = 'background'
const LOCAL_KEY_RE = /^bd_[a-z0-9]{6,32}-[a-z0-9]{10}\.webp$/
const SAMPLE = 48

type RGB = [number, number, number]

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function hex(rgb: RGB): string {
  return '#' + rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')
}

function rgbOf(h: string): RGB {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}

function luminance(h: string): number {
  const channel = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = rgbOf(h)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function rgbToHsl([r0, g0, b0]: RGB): { h: number; s: number; l: number } {
  const r = r0 / 255, g = g0 / 255, b = b0 / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return { h: h * 360, s, l }
}

function hslToRgb(h: number, s: number, l: number): RGB {
  h = ((h % 360) + 360) % 360
  s = clamp(s, 0, 1)
  l = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let rgb: RGB
  if (h < 60) rgb = [c, x, 0]
  else if (h < 120) rgb = [x, c, 0]
  else if (h < 180) rgb = [0, c, x]
  else if (h < 240) rgb = [0, x, c]
  else if (h < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return [Math.round((rgb[0] + m) * 255), Math.round((rgb[1] + m) * 255), Math.round((rgb[2] + m) * 255)]
}

const hsl = (h: number, s: number, l: number) => hex(hslToRgb(h, s, l))

/** Moves a color's lightness until it meets min contrast against every background (or hits black/white). */
function ensureContrast(color: string, backgrounds: string[], min: number, direction: 'darker' | 'lighter'): string {
  const { h, s } = rgbToHsl(rgbOf(color))
  let { l } = rgbToHsl(rgbOf(color))
  let out = color
  for (let i = 0; i < 100; i++) {
    if (backgrounds.every((bg) => contrastRatio(out, bg) >= min)) return out
    l += direction === 'darker' ? -0.01 : 0.01
    if (l < 0 || l > 1) break
    out = hsl(h, s, l)
  }
  // Fall back to whichever of black/white reads best across the backgrounds.
  const worst = (c: string) => Math.min(...backgrounds.map((bg) => contrastRatio(c, bg)))
  return worst(out) >= min ? out : worst('#000000') >= worst('#ffffff') ? '#000000' : '#ffffff'
}

function bestTextOn(bg: string): string {
  return contrastRatio('#ffffff', bg) >= contrastRatio('#111111', bg) ? '#ffffff' : '#111111'
}

interface Cluster {
  rgb: RGB
  count: number
  h: number
  s: number
  l: number
  chroma: number
}

function clusterPixels(data: Buffer, channels: number): { clusters: Cluster[]; total: number; meanLum: number } {
  const bins = new Map<number, { r: number; g: number; b: number; n: number }>()
  let total = 0
  let lumSum = 0
  for (let i = 0; i + channels - 1 < data.length; i += channels) {
    const a = channels === 4 ? data[i + 3] / 255 : 1
    // Transparent pixels count as white, like a thumbnail shown on a light tile.
    const r = data[i] * a + 255 * (1 - a)
    const g = data[i + 1] * a + 255 * (1 - a)
    const b = data[i + 2] * a + 255 * (1 - a)
    const key = (Math.round(r) >> 4) * 256 + (Math.round(g) >> 4) * 16 + (Math.round(b) >> 4)
    const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, n: 0 }
    bin.r += r
    bin.g += g
    bin.b += b
    bin.n++
    bins.set(key, bin)
    total++
    lumSum += luminance(hex([r, g, b]))
  }
  const clusters: Cluster[] = [...bins.values()].map((bin) => {
    const rgb: RGB = [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n]
    const { h, s, l } = rgbToHsl(rgb)
    const chroma = (Math.max(...rgb) - Math.min(...rgb)) / 255
    return { rgb, count: bin.n, h, s, l, chroma }
  })
  clusters.sort((a, b) => b.count - a.count)
  return { clusters, total, meanLum: total ? lumSum / total : 1 }
}

/** Builds all 25 theme tokens from raw RGB(A) pixels. Exported for tests. */
export function paletteFromPixels(data: Buffer, channels: number): ThemeTokens {
  const { clusters, total, meanLum } = clusterPixels(data, channels)
  const dark = meanLum < 0.22

  // Dominant hue: circular mean of hues weighted by chroma and area, ignoring near-black/near-white pixels.
  let hx = 0, hy = 0, satSum = 0, weightSum = 0
  for (const c of clusters) {
    if (c.l < 0.06 || c.l > 0.96) continue
    const w = c.count * c.chroma
    hx += w * Math.cos((c.h * Math.PI) / 180)
    hy += w * Math.sin((c.h * Math.PI) / 180)
    satSum += w * c.s
    weightSum += w
  }
  const colorful = weightSum > total * 0.04
  const hue = colorful ? ((Math.atan2(hy, hx) * 180) / Math.PI + 360) % 360 : 35
  const baseSat = colorful ? clamp(satSum / weightSum, 0.12, 0.7) : 0.06

  // Vibrant accent: well-represented cluster with the strongest chroma, favoring mid lightness.
  let accentCluster: Cluster | null = null
  let best = 0
  for (const c of clusters) {
    if (c.count < Math.max(2, total * 0.008)) continue
    const mid = 1 - Math.abs(c.l - 0.5) * 1.2
    const score = c.chroma * Math.sqrt(c.count / total) * Math.max(0.15, mid)
    if (score > best) {
      best = score
      accentCluster = c
    }
  }
  const accentHue = accentCluster && accentCluster.chroma > 0.08 ? accentCluster.h : hue
  const accentSat = accentCluster && accentCluster.chroma > 0.08 ? clamp(accentCluster.s, 0.45, 0.85) : colorful ? 0.55 : 0.35
  const accentL = accentCluster && accentCluster.chroma > 0.08 ? clamp(accentCluster.l, 0.32, 0.62) : 0.45

  const tint = clamp(baseSat * 0.55, 0.06, 0.4)
  let t: ThemeTokens
  if (!dark) {
    t = {
      bg: hsl(hue, tint, 0.9),
      head: hsl(hue, tint * 0.9, 0.94),
      list: hsl(hue, tint * 1.1, 0.84),
      card: hsl(hue, tint * 0.5, 0.985),
      'surface-2': hsl(hue, tint * 0.8, 0.945),
      modal: hsl(hue, tint * 0.5, 0.985),
      text: hsl(hue, clamp(baseSat * 0.6, 0.1, 0.45), 0.1),
      muted: hsl(hue, clamp(baseSat * 0.5, 0.08, 0.35), 0.3),
      border: hsl(hue, tint * 1.1, 0.72),
      'line-strong': hsl(hue, tint, 0.42),
      accent: hsl(accentHue, accentSat, accentL),
      'accent-text': '#ffffff',
      'accent-hover': hsl(accentHue, accentSat, accentL - 0.1),
      'accent-soft': hsl(accentHue, clamp(accentSat * 0.7, 0.2, 0.6), 0.88),
      tick: hsl(accentHue, accentSat, accentL),
      topbar: hsl(hue, clamp(baseSat * 0.6, 0.1, 0.5), 0.12),
      'topbar-text': '#ffffff',
      'topbar-accent': hsl(accentHue, clamp(accentSat * 0.9, 0.35, 0.8), 0.7),
      'topbar-accent-text': '#111111',
      input: hsl(hue, tint * 0.3, 0.995),
      hover: hsl(hue, tint * 1.1, 0.78),
      weekend: hsl(hue, tint * 0.8, 0.93),
      out: hsl(hue, tint * 0.9, 0.87),
      today: hsl(45, 0.85, 0.9),
      link: hsl(accentHue, accentSat, accentL),
    }
  } else {
    t = {
      bg: hsl(hue, tint * 1.1, 0.09),
      head: hsl(hue, tint * 1.1, 0.13),
      list: hsl(hue, tint * 1.1, 0.15),
      card: hsl(hue, tint, 0.21),
      'surface-2': hsl(hue, tint * 1.1, 0.12),
      modal: hsl(hue, tint * 1.1, 0.13),
      text: hsl(hue, 0.25, 0.93),
      muted: hsl(hue, 0.2, 0.76),
      border: hsl(hue, tint, 0.33),
      'line-strong': hsl(hue, tint * 0.8, 0.55),
      accent: hsl(accentHue, clamp(accentSat * 0.9, 0.4, 0.8), Math.max(accentL, 0.62)),
      'accent-text': '#111111',
      'accent-hover': hsl(accentHue, accentSat * 0.9, Math.max(accentL, 0.62) + 0.1),
      'accent-soft': hsl(accentHue, 0.35, 0.27),
      tick: hsl(accentHue, clamp(accentSat * 0.9, 0.4, 0.8), Math.max(accentL, 0.62)),
      topbar: hsl(hue, tint * 1.2, 0.05),
      'topbar-text': hsl(hue, 0.25, 0.93),
      'topbar-accent': hsl(accentHue, clamp(accentSat * 0.9, 0.4, 0.8), Math.max(accentL, 0.62)),
      'topbar-accent-text': '#111111',
      input: hsl(hue, tint * 1.1, 0.1),
      hover: hsl(hue, tint, 0.27),
      weekend: hsl(hue, tint * 1.1, 0.12),
      out: hsl(hue, tint * 1.1, 0.1),
      today: hsl(hue, 0.3, 0.26),
      link: hsl(accentHue, clamp(accentSat * 0.9, 0.4, 0.8), 0.74),
    }
  }

  const surfaces = [t.bg, t.list, t.card, t.modal, t['surface-2'], t.input, t.hover, t.head]
  const dir = dark ? 'lighter' : 'darker'
  t.text = ensureContrast(t.text, surfaces, 7, dir)
  t.muted = ensureContrast(t.muted, [t.bg, t.list, t.card, t.modal, t['surface-2'], t.input], 4.5, dir)

  // Accent: keep it vivid but make sure it stands out from the card and list surfaces (>= 3:1).
  t.accent = ensureContrast(t.accent, [t.card, t.list, t.bg], 3, dir)
  t.tick = t.accent
  t['accent-text'] = bestTextOn(t.accent)
  if (contrastRatio(t['accent-text'], t.accent) < 4.5) {
    t.accent = ensureContrast(t.accent, [t['accent-text']], 4.5, t['accent-text'] === '#ffffff' ? 'darker' : 'lighter')
  }
  const ah = rgbToHsl(rgbOf(t.accent))
  t['accent-hover'] = hsl(ah.h, ah.s, dark ? Math.min(0.9, ah.l + 0.1) : Math.max(0.05, ah.l - 0.1))
  if (contrastRatio(t['accent-text'], t['accent-hover']) < 4.5) t['accent-hover'] = t.accent
  t.link = ensureContrast(t.accent, [t.card, t.modal, t.list, t.bg], 4.5, dir)

  t['topbar-text'] = ensureContrast(t['topbar-text'], [t.topbar], 7, 'lighter')
  t['topbar-accent-text'] = bestTextOn(t['topbar-accent'])
  if (contrastRatio(t['topbar-accent-text'], t['topbar-accent']) < 4.5) {
    t['topbar-accent'] = ensureContrast(t['topbar-accent'], [t['topbar-accent-text']], 4.5, t['topbar-accent-text'] === '#ffffff' ? 'darker' : 'lighter')
  }
  // Borders should be visibly distinct from the surfaces they outline.
  t.border = ensureContrast(t.border, [t.card, t.list], 1.35, dir)
  t['line-strong'] = ensureContrast(t['line-strong'], [t.card, t.list, t.input], 3, dir)

  const out = {} as ThemeTokens
  for (const key of THEME_TOKEN_KEYS) out[key] = t[key].toLowerCase()
  return out
}

/** Extracts the palette from an encoded image (PNG, JPEG, WebP, GIF). */
export async function paletteFromImage(bytes: Uint8Array): Promise<ThemeTokens> {
  const { data, info } = await sharp(bytes, { animated: false, limitInputPixels: 40_000_000, failOn: 'error' })
    .rotate()
    .resize(SAMPLE, SAMPLE, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return paletteFromPixels(data, info.channels)
}

const cache = new Map<string, ThemeTokens | null>()
const pending = new Map<string, Promise<void>>()

export function isLocalThumbnailKey(key: string | null | undefined): key is string {
  return typeof key === 'string' && !isLinkedThumbnailKey(key) && LOCAL_KEY_RE.test(key)
}

async function load(ctx: Ctx, key: string): Promise<void> {
  try {
    const bytes = await fs.promises.readFile(path.join(boardThumbnailsDir(ctx), key))
    cache.set(key, await paletteFromImage(bytes))
  } catch {
    cache.set(key, null)
  }
}

/**
 * Makes sure every local board thumbnail's palette is in the cache. Called from request middleware before
 * synchronous board DTOs are built, so the first load after a restart or a thumbnail change is already themed.
 */
export async function warmThumbnailThemes(ctx: Ctx): Promise<void> {
  await warmLocalThumbnailThemes(ctx)
  await warmBackgroundThemes(ctx)
}

async function warmLocalThumbnailThemes(ctx: Ctx): Promise<void> {
  let keys: string[]
  try {
    keys = ctx.db
      .all<{ thumbnail_key: string }>('SELECT DISTINCT thumbnail_key FROM boards WHERE thumbnail_key IS NOT NULL')
      .map((r) => r.thumbnail_key)
      .filter((k) => isLocalThumbnailKey(k) && !cache.has(k))
  } catch {
    return
  }
  await Promise.all(
    keys.map((key) => {
      let p = pending.get(key)
      if (!p) {
        p = load(ctx, key).finally(() => pending.delete(key))
        pending.set(key, p)
      }
      return p
    }),
  )
  // Drop entries for thumbnails no board uses any more, so the cache stays small.
  if (cache.size > 200) {
    const live = new Set(
      ctx.db.all<{ thumbnail_key: string }>('SELECT DISTINCT thumbnail_key FROM boards WHERE thumbnail_key IS NOT NULL').map((r) => r.thumbnail_key),
    )
    for (const k of cache.keys()) if (!live.has(k)) cache.delete(k)
  }
}

/** Cached palette for a board's thumbnail key, or null (no thumbnail, linked URL, unreadable file, or not warmed). */
export function thumbnailThemeTokensFor(key: string | null | undefined): ThemeTokens | null {
  if (!isLocalThumbnailKey(key)) return null
  return cache.get(key) ?? null
}

/**
 * "Match background" board theme: the same 25-token palette, drawn from the board's background image.
 * Cached in memory by background_key, so replacing or removing the background refreshes the palette.
 * A background stored as a linked https:// URL (key "url:https://..." or a bare https URL) is fetched
 * with SSRF checks, a size limit, and a timeout. Board backgrounds uploaded today are local files.
 */

const STORAGE_KEY_RE = /^\d{4}\/\d{2}\/[a-z0-9]{16}(\.[a-z0-9]{1,8})?$/
const LINKED_MAX_BYTES = 8 * 1024 * 1024
const LINKED_TIMEOUT_MS = 5000
const LINKED_MAX_REDIRECTS = 3
const LINKED_FAIL_TTL_MS = 60_000

const bgCache = new Map<string, ThemeTokens | null>()
const bgFailedAt = new Map<string, number>()
const bgPending = new Map<string, Promise<void>>()

export function linkedBackgroundUrl(key: string | null | undefined): string | null {
  if (typeof key !== 'string' || !key) return null
  const raw = key.startsWith('url:') ? key.slice(4) : key
  if (!/^https:\/\//i.test(raw)) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

export function isLocalBackgroundKey(key: string | null | undefined): key is string {
  return typeof key === 'string' && STORAGE_KEY_RE.test(key)
}

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = p
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 192 && b === 0) return true
  if (a >= 224) return true
  return false
}

/** True when an IP must not be fetched (loopback, private, link-local, multicast, unspecified). */
export function isBlockedAddress(ip: string): boolean {
  const kind = net.isIP(ip)
  if (kind === 4) return ipv4Private(ip)
  if (kind === 6) {
    const x = ip.toLowerCase()
    if (x === '::1' || x === '::') return true
    if (x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('ff')) return true
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return ipv4Private(mapped[1])
    return false
  }
  return true
}

async function assertPublicHttps(url: string): Promise<URL> {
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error('https only')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('blocked host')
  }
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new Error('blocked address')
    return u
  }
  const answers = await dns.lookup(host, { all: true })
  if (!answers.length || answers.some((a) => isBlockedAddress(a.address))) throw new Error('blocked address')
  return u
}

async function readLimited(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared > max) throw new Error('too large')
  if (!res.body) throw new Error('empty')
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      throw new Error('too large')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

/** Fetch a linked https image safely. Exported for tests. */
export async function fetchLinkedImage(url: string): Promise<Buffer> {
  let current = url
  for (let hop = 0; hop <= LINKED_MAX_REDIRECTS; hop++) {
    const u = await assertPublicHttps(current)
    const res = await fetch(u, {
      redirect: 'manual',
      signal: AbortSignal.timeout(LINKED_TIMEOUT_MS),
      headers: { accept: 'image/png,image/jpeg,image/webp,image/gif,image/*;q=0.8' },
    })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      await res.body?.cancel()
      if (!loc) throw new Error('bad redirect')
      current = new URL(loc, u).toString()
      continue
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error('bad status')
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (type && !type.startsWith('image/') && type !== 'application/octet-stream') {
      await res.body?.cancel()
      throw new Error('not an image')
    }
    return readLimited(res, LINKED_MAX_BYTES)
  }
  throw new Error('too many redirects')
}

async function loadBackground(ctx: Ctx, key: string): Promise<void> {
  try {
    let bytes: Buffer
    const linked = linkedBackgroundUrl(key)
    if (linked) bytes = await fetchLinkedImage(linked)
    else if (isLocalBackgroundKey(key)) bytes = await fs.promises.readFile(ctx.storage.resolve(key))
    else {
      bgCache.set(key, null)
      return
    }
    bgCache.set(key, await paletteFromImage(bytes))
    bgFailedAt.delete(key)
  } catch {
    bgCache.set(key, null)
    if (linkedBackgroundUrl(key)) bgFailedAt.set(key, Date.now())
  }
}

async function warmBackgroundThemes(ctx: Ctx): Promise<void> {
  let keys: string[]
  try {
    keys = ctx.db
      .all<{ background_key: string }>('SELECT DISTINCT background_key FROM boards WHERE background_key IS NOT NULL')
      .map((r) => r.background_key)
      .filter((k) => {
        if (!isLocalBackgroundKey(k) && !linkedBackgroundUrl(k)) return false
        if (!bgCache.has(k)) return true
        const failed = bgFailedAt.get(k)
        return failed !== undefined && Date.now() - failed > LINKED_FAIL_TTL_MS
      })
  } catch {
    return
  }
  await Promise.all(
    keys.map((key) => {
      let p = bgPending.get(key)
      if (!p) {
        p = loadBackground(ctx, key).finally(() => bgPending.delete(key))
        bgPending.set(key, p)
      }
      return p
    }),
  )
  if (bgCache.size > 200) {
    const live = new Set(
      ctx.db.all<{ background_key: string }>('SELECT DISTINCT background_key FROM boards WHERE background_key IS NOT NULL').map((r) => r.background_key),
    )
    for (const k of bgCache.keys()) {
      if (!live.has(k)) {
        bgCache.delete(k)
        bgFailedAt.delete(k)
      }
    }
  }
}

/** Cached palette for a board background key, or null when there is no usable background image. */
export function backgroundThemeTokensFor(key: string | null | undefined): ThemeTokens | null {
  if (!key || (!isLocalBackgroundKey(key) && !linkedBackgroundUrl(key))) return null
  return bgCache.get(key) ?? null
}
