import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Context } from 'hono'
import type { Ctx } from '../context'
import { isImageMime } from '../services/dto'
import { escapeHtml } from '../util/text'
import { currentBranding } from '../branding'
import { effectiveInstanceLabel } from '../instanceBranding'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
}

export function resolvePublicFile(root: string, requestPath: string): string | null {
  if (requestPath === '/' || requestPath === '') return null
  let decoded: string
  try {
    decoded = decodeURIComponent(requestPath)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) return null
  const full = path.resolve(root, '.' + decoded)
  const base = path.resolve(root)
  if (full !== base && !full.startsWith(base + path.sep)) return null
  try {
    if (!fs.statSync(full).isFile()) return null
  } catch {
    return null
  }
  return full
}

export function contentTypeFor(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

export async function sendPublicFile(c: Context, file: string, requestPath: string): Promise<Response> {
  const data = await fsp.readFile(file)
  const headers: Record<string, string> = {
    'content-type': contentTypeFor(file),
    'x-content-type-options': 'nosniff',
  }
  headers['cache-control'] = requestPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  return c.body(data, 200, headers)
}

export function renderIndex(ctx: Ctx): string | null {
  const file = path.join(ctx.config.publicDir, 'index.html')
  if (!fs.existsSync(file)) return null
  const brand = currentBranding().branding
  const label = effectiveInstanceLabel(ctx)
  const pageTitle = label ? 'Woodstack · ' + label : 'Woodstack'
  let html = fs
    .readFileSync(file, 'utf8')
    .replaceAll('<base href="/">', `<base href="${escapeHtml(ctx.config.basePath)}">`)
    .replaceAll('content="%%WAYPOINT_BASE%%"', `content="${escapeHtml(ctx.config.basePath)}"`)
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<meta name="theme-color" content="[^"]*" \/?>/, `<meta name="theme-color" content="${escapeHtml(brand.themeColor)}" />`)
  const head: string[] = []
  const tokens = Object.entries(brand.rootTokens)
  if (tokens.length) {
    head.push(`<style id="waypoint-brand-tokens">:root{${tokens.map(([k, v]) => `${k}:${v.replace(/[<>]/g, '')}`).join(';')}}</style>`)
  }
  if (brand.cssUrl) head.push(`<link rel="stylesheet" href="./${escapeHtml(brand.cssUrl)}" />`)
  if (head.length) html = html.replace('</head>', `${head.join('\n    ')}\n  </head>`)
  return html
}

/** Web app manifest with the instance name, tagline, and colors. */
export function manifestResponse(c: Context, ctx?: Ctx): Response {
  const brand = currentBranding().branding
  const label = ctx ? effectiveInstanceLabel(ctx) : brand.instanceLabel
  const manifestName = label ? 'Woodstack · ' + label : 'Woodstack'
  const manifest = {
    name: manifestName,
    short_name: 'Woodstack',
    description: brand.tagline,
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: brand.backgroundColor,
    theme_color: brand.themeColor,
    icons: [
      { src: 'icons/icon-192.png?v=3', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png?v=3', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-192-maskable.png?v=3', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: 'icons/icon-maskable-512.png?v=3', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
  return c.body(JSON.stringify(manifest, null, 2), 200, {
    'content-type': 'application/manifest+json',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  })
}

export function indexResponse(c: Context, ctx: Ctx): Response {
  const html = renderIndex(ctx)
  if (!html) {
    const message = (process.env.WOODSTACK_DEV || process.env.WAYPOINT_DEV)
      ? 'The interface is served by the dev server.'
      : 'The interface has not been built. Run npm run build, then start the server again.'
    return c.text(message, 503)
  }
  return c.html(html, 200, {
    'cache-control': 'no-store',
    'content-security-policy': [
      "default-src 'self'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
      "frame-src 'self' https://miro.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; '),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    'x-frame-options': 'SAMEORIGIN',
  })
}

/** Miro is the only outside site allowed to frame an embed page. Every other page keeps frame-ancestors 'self'. */
export const EMBED_FRAME_ANCESTORS = "frame-ancestors 'self' https://miro.com https://*.miro.com"

/** The app shell for /embed/board/:id. No X-Frame-Options here (it cannot name Miro); CSP frame-ancestors does the job. */
export function embedIndexResponse(c: Context, ctx: Ctx): Response {
  const html = renderIndex(ctx)
  if (!html) return c.text('The interface has not been built. Run npm run build, then start the server again.', 503)
  return c.html(html, 200, {
    'cache-control': 'no-store',
    'content-security-policy': [
      "default-src 'self'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
      EMBED_FRAME_ANCESTORS,
    ].join('; '),
    'x-content-type-options': 'nosniff',
    // The token rides in the page URL, so never send that URL onward as a referrer.
    'referrer-policy': 'no-referrer',
  })
}

export function embedDeniedPage(c: Context, status: 401 | 403, message: string): Response {
  const esc = message.replace(/[<>&"]/g, '')
  return c.html(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Woodstack</title><body style="font-family:Inter,system-ui,sans-serif;padding:32px"><h1 style="font-size:18px">Waypoint</h1><p>${esc}</p></body>`,
    status,
    {
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; ${EMBED_FRAME_ANCESTORS}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  )
}

export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file'
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

export function inlineType(mime: string | null): boolean {
  if (!mime) return false
  if (mime === 'image/svg+xml') return false
  return isImageMime(mime) || mime === 'application/pdf' || mime === 'text/plain'
}

export type PreviewKind = 'image' | 'pdf' | 'text' | 'audio' | 'video'

const PREVIEW_EXT: Record<string, PreviewKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image',
  pdf: 'pdf',
  txt: 'text', md: 'text', markdown: 'text', json: 'text', csv: 'text', log: 'text', xml: 'text', yaml: 'text', yml: 'text',
  mp3: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio',
  mp4: 'video', webm: 'video', m4v: 'video', mov: 'video',
}

const AUDIO_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
}
const VIDEO_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/mp4', mov: 'video/quicktime',
}
const IMAGE_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
}

function extOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/)
  return m ? m[1] : ''
}

/** Safe types the in-card viewer may show inline. HTML and SVG are never included. */
export function previewKind(mime: string | null, name: string): PreviewKind | null {
  const ext = extOf(name)
  const m = (mime || '').split(';')[0].trim().toLowerCase()
  if (m === 'image/svg+xml' || ext === 'svg' || m === 'text/html' || m === 'application/xhtml+xml' || ext === 'html' || ext === 'htm') return null
  if (isImageMime(m) || PREVIEW_EXT[ext] === 'image') return 'image'
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (m.startsWith('audio/') || PREVIEW_EXT[ext] === 'audio') return 'audio'
  if (m.startsWith('video/') || PREVIEW_EXT[ext] === 'video') return 'video'
  if (m.startsWith('text/') || m === 'application/json' || m === 'application/xml' || m === 'text/xml' || PREVIEW_EXT[ext] === 'text') return 'text'
  return null
}

/** Content type to send when a previewable file is shown inline. Text is always plain text so a browser never runs it. */
export function previewContentType(kind: PreviewKind, mime: string | null, name: string): string {
  const ext = extOf(name)
  const m = (mime || '').split(';')[0].trim().toLowerCase()
  if (kind === 'text') return 'text/plain; charset=utf-8'
  if (kind === 'pdf') return 'application/pdf'
  if (kind === 'image') return isImageMime(m) ? m : IMAGE_BY_EXT[ext] || 'application/octet-stream'
  if (kind === 'audio') return m.startsWith('audio/') ? m : AUDIO_BY_EXT[ext] || 'application/octet-stream'
  return m.startsWith('video/') ? m : VIDEO_BY_EXT[ext] || 'application/octet-stream'
}
