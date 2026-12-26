import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { THEME_TOKEN_KEYS, validateThemeTokens, type ThemeTokens } from '../src/shared/customTheme'
import { boardTheme } from '../src/shared/palette'
import {
  contrastRatio,
  isBlockedAddress,
  linkedBackgroundUrl,
  paletteFromImage,
} from '../src/server/services/thumbnailTheme'

let current: TestApp | null = null
afterEach(() => {
  current?.cleanup()
  current = null
})

const patch = (body: unknown): RequestInit => ({
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

async function photo(base: string, accent: string): Promise<Buffer> {
  return sharp({ create: { width: 640, height: 360, channels: 3, background: base } })
    .composite([
      {
        input: await sharp({ create: { width: 180, height: 140, channels: 3, background: accent } }).png().toBuffer(),
        left: 40,
        top: 50,
      },
    ])
    .png()
    .toBuffer()
}

function upload(bytes: Uint8Array, name: string, type: string): RequestInit {
  const form = new FormData()
  form.append('file', new Blob([bytes as BlobPart], { type }), name)
  return { method: 'POST', body: form }
}

async function newBoard(t: TestApp, cookie: string, title = 'Background theme board'): Promise<string> {
  const created = await api(t.app, cookie, '/api/boards', json({ title, template: 'blank', visibility: 'private' }))
  expect(created.status).toBe(201)
  return created.data.id as string
}

function expectReadable(tokens: ThemeTokens) {
  expect('tokens' in validateThemeTokens(tokens)).toBe(true)
  expect(Object.keys(tokens).sort()).toEqual([...THEME_TOKEN_KEYS].sort())
  for (const surface of ['bg', 'list', 'card', 'modal'] as const) {
    expect(contrastRatio(tokens.text, tokens[surface]), 'text on ' + surface).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(tokens.muted, tokens[surface]), 'muted on ' + surface).toBeGreaterThanOrEqual(4.5)
  }
  expect(contrastRatio(tokens['accent-text'], tokens.accent)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(tokens.link, tokens.card)).toBeGreaterThanOrEqual(4.5)
}

describe('background image theme', () => {
  it('keeps the background theme key and rejects unknown themes', () => {
    expect(boardTheme('background')).toBe('background')
    expect(boardTheme('thumbnail')).toBe('thumbnail')
  })

  it('blocks private and loopback addresses used by linked background URLs', () => {
    expect(linkedBackgroundUrl('url:https://cdn.example.com/bg.jpg')).toBe('https://cdn.example.com/bg.jpg')
    expect(linkedBackgroundUrl('https://cdn.example.com/bg.jpg')).toBe('https://cdn.example.com/bg.jpg')
    expect(linkedBackgroundUrl('http://cdn.example.com/bg.jpg')).toBeNull()
    expect(linkedBackgroundUrl('url:http://cdn.example.com/bg.jpg')).toBeNull()
    expect(linkedBackgroundUrl('2026/01/abcdefghijklmnop.jpg')).toBeNull()
    for (const ip of ['127.0.0.1', '10.0.0.4', '192.168.1.9', '172.16.0.1', '169.254.169.254', '::1', '0.0.0.0']) {
      expect(isBlockedAddress(ip), ip).toBe(true)
    }
    expect(isBlockedAddress('8.8.8.8')).toBe(false)
  })

  it('extracts a readable palette from a background image, refreshes when it is replaced, and falls back when missing', async () => {
    const t = (current = makeApp())
    const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const id = await newBoard(t, jordan)

    const missing = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'background' }))
    expect(missing.status).toBe(200)
    expect(missing.data.theme).toBe('background')
    let snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.theme).toBe('background')
    expect(snap.data.board.backgroundThemeTokens ?? null).toBeNull()
    expect(snap.data.board.background.imageUrl ?? null).toBeNull()

    const up = await api(t.app, jordan, '/api/boards/' + id + '/background', upload(await photo('#1d4e89', '#f2c14e'), 'ocean.png', 'image/png'))
    expect(up.status).toBe(200)
    expect(up.data.background.imageUrl).toBeTruthy()

    const pick = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'background' }))
    expect(pick.status).toBe(200)
    expect(pick.data.theme).toBe('background')
    // Applying the background theme must keep the background image.
    expect(pick.data.background.imageUrl).toBeTruthy()

    snap = await api(t.app, jordan, '/api/boards/' + id)
    const first = snap.data.board.backgroundThemeTokens as ThemeTokens
    expect(first).toBeTruthy()
    expectReadable(first)
    expect(snap.data.board.background.imageUrl).toBeTruthy()
    const list = await api(t.app, jordan, '/api/boards?archived=include')
    expect(list.data.boards.find((b: any) => b.id === id).backgroundThemeTokens).toEqual(first)

    const replaced = await api(
      t.app,
      jordan,
      '/api/boards/' + id + '/background',
      upload(await photo('#7a1f3d', '#f4a261'), 'wine.png', 'image/png'),
    )
    expect(replaced.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    const second = snap.data.board.backgroundThemeTokens as ThemeTokens
    expectReadable(second)
    expect(second.bg).not.toBe(first.bg)
    expect(snap.data.board.theme).toBe('background')

    const cleared = await api(t.app, jordan, '/api/boards/' + id + '/background', { method: 'DELETE' })
    expect(cleared.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.theme).toBe('background')
    expect(snap.data.board.backgroundThemeTokens ?? null).toBeNull()
  })

  it('extracts thumbnail and background palettes independently when both images are set', async () => {
    const t = (current = makeApp())
    const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const id = await newBoard(t, jordan, 'Both images')
    expect((await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', upload(await photo('#e8762b', '#c2185b'), 'sunset.png', 'image/png'))).status).toBe(200)
    expect((await api(t.app, jordan, '/api/boards/' + id + '/background', upload(await photo('#1f5a2e', '#d9a521'), 'forest.png', 'image/png'))).status).toBe(200)

    let snap = await api(t.app, jordan, '/api/boards/' + id)
    const thumb = snap.data.board.thumbnailThemeTokens as ThemeTokens
    const bg = snap.data.board.backgroundThemeTokens as ThemeTokens
    expectReadable(thumb)
    expectReadable(bg)
    expect(thumb.bg).not.toBe(bg.bg)

    const fromThumb = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'thumbnail' }))
    expect(fromThumb.data.theme).toBe('thumbnail')
    expect(fromThumb.data.background.imageUrl).toBeTruthy()

    const fromBg = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'background' }))
    expect(fromBg.data.theme).toBe('background')
    expect(fromBg.data.background.imageUrl).toBeTruthy()
    snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.thumbnailThemeTokens).toEqual(thumb)
    expect(snap.data.board.backgroundThemeTokens).toEqual(bg)

    const direct = await paletteFromImage(await photo('#1f5a2e', '#d9a521'))
    expectReadable(direct)
  })

  it('reads a linked https background and ignores a linked URL that points at a private address', async () => {
    const t = (current = makeApp())
    const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const id = await newBoard(t, jordan, 'Linked background')
    const bytes = await photo('#2457a6', '#f0b429')
    const { createServer } = await import('node:https')
    const { execFileSync } = await import('node:child_process')
    const { mkdtempSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const dir = mkdtempSync(path.join(tmpdir(), 'bg-cert-'))
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
      '-days', '1', '-subj', '/CN=localhost',
    ])
    const server = createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': bytes.length })
      res.end(bytes)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      t.ctx.db.run('UPDATE boards SET background_key = ? WHERE id = ?', ['url:https://127.0.0.1:' + port + '/bg.png', id])
      await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'background' }))
      const snap = await api(t.app, jordan, '/api/boards/' + id)
      expect(snap.data.board.backgroundThemeTokens ?? null).toBeNull()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
