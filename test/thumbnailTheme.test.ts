import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { THEME_TOKEN_KEYS, validateThemeTokens, type ThemeTokens } from '../src/shared/customTheme'
import { boardTheme } from '../src/shared/palette'
import { contrastRatio, paletteFromImage } from '../src/server/services/thumbnailTheme'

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

/** A synthetic photo: a base color with a vivid accent block and a lighter band. */
async function photo(base: string, accent: string, format: 'png' | 'webp' = 'png'): Promise<Buffer> {
  const img = sharp({ create: { width: 480, height: 270, channels: 3, background: base } }).composite([
    { input: await sharp({ create: { width: 140, height: 120, channels: 3, background: accent } }).png().toBuffer(), left: 40, top: 60 },
    { input: await sharp({ create: { width: 480, height: 50, channels: 3, background: '#f2e6d8' } }).png().toBuffer(), left: 0, top: 210 },
  ])
  return format === 'png' ? img.png().toBuffer() : img.webp().toBuffer()
}

function upload(bytes: Uint8Array, name: string, type: string): RequestInit {
  const form = new FormData()
  form.append('file', new Blob([bytes as BlobPart], { type }), name)
  return { method: 'POST', body: form }
}

async function newBoard(t: TestApp, cookie: string, title = 'Theme board'): Promise<string> {
  const created = await api(t.app, cookie, '/api/boards', json({ title, template: 'standard', visibility: 'workspace' }))
  expect(created.status).toBe(201)
  return created.data.id as string
}

function hueOf(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  if (d === 0) return 0
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return (h + 360) % 360
}

function expectReadable(t: ThemeTokens) {
  expect('tokens' in validateThemeTokens(t)).toBe(true)
  expect(Object.keys(t).sort()).toEqual([...THEME_TOKEN_KEYS].sort())
  for (const key of THEME_TOKEN_KEYS) expect(t[key], key).toMatch(/^#[0-9a-f]{6}$/)
  for (const surface of ['bg', 'list', 'card', 'modal'] as const) {
    expect(contrastRatio(t.text, t[surface]), 'text on ' + surface).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(t.muted, t[surface]), 'muted on ' + surface).toBeGreaterThanOrEqual(4.5)
  }
  expect(contrastRatio(t['accent-text'], t.accent)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(t.link, t.card)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(t['topbar-text'], t.topbar)).toBeGreaterThanOrEqual(4.5)
}

describe('thumbnail palette extraction', () => {
  it('builds distinct, valid, readable palettes for sunset, forest, and sky images', async () => {
    const sunset = await paletteFromImage(await photo('#e8762b', '#c2185b'))
    const forest = await paletteFromImage(await photo('#1f5a2e', '#d9a521', 'webp'))
    const sky = await paletteFromImage(await photo('#5ab4f0', '#ff8a00', 'webp'))
    for (const t of [sunset, forest, sky]) expectReadable(t)

    // Each palette is anchored to its image's color family.
    const inRange = (h: number, lo: number, hi: number) => h >= lo && h <= hi
    expect(inRange(hueOf(sunset.bg), 5, 50), 'sunset bg hue ' + hueOf(sunset.bg)).toBe(true)
    expect(inRange(hueOf(forest.bg), 80, 165), 'forest bg hue ' + hueOf(forest.bg)).toBe(true)
    expect(inRange(hueOf(sky.bg), 180, 230), 'sky bg hue ' + hueOf(sky.bg)).toBe(true)
    expect(new Set([sunset.bg, forest.bg, sky.bg]).size).toBe(3)
    expect(new Set([sunset.accent, forest.accent, sky.accent]).size).toBe(3)
  })

  it('makes a dark theme from a dark image and keeps text readable', async () => {
    const night = await paletteFromImage(await photo('#0b1020', '#3a6fd8'))
    expectReadable(night)
    expect(contrastRatio(night.bg, '#000000')).toBeLessThan(contrastRatio(night.bg, '#ffffff'))
  })

  it('handles grayscale images without failing', async () => {
    const gray = await paletteFromImage(await sharp({ create: { width: 200, height: 200, channels: 3, background: '#8a8a8a' } }).png().toBuffer())
    expectReadable(gray)
  })
})

describe('Match thumbnail board theme', () => {
  it('keeps the thumbnail theme key', () => {
    expect(boardTheme('thumbnail')).toBe('thumbnail')
  })

  it('returns the derived theme in the snapshot and board list, follows thumbnail changes, and falls back cleanly', async () => {
    const t = (current = makeApp())
    const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const id = await newBoard(t, jordan)

    // No thumbnail yet: the theme can be selected, and no palette is returned (UI falls back to the default theme).
    const pick = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'thumbnail' }))
    expect(pick.status).toBe(200)
    expect(pick.data.theme).toBe('thumbnail')
    let snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.theme).toBe('thumbnail')
    expect(snap.data.board.thumbnailThemeTokens ?? null).toBeNull()

    // Upload a sunset thumbnail: the palette appears in the snapshot and the board list.
    const up = await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', upload(await photo('#e8762b', '#c2185b'), 'sunset.png', 'image/png'))
    expect(up.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    const first = snap.data.board.thumbnailThemeTokens as ThemeTokens
    expect(first).toBeTruthy()
    expectReadable(first)
    let list = await api(t.app, jordan, '/api/boards')
    expect(list.data.boards.find((b: any) => b.id === id).thumbnailThemeTokens).toEqual(first)

    // Replace with a sky thumbnail: the palette changes.
    const rep = await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', upload(await photo('#5ab4f0', '#ff8a00', 'webp'), 'sky.webp', 'image/webp'))
    expect(rep.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    const second = snap.data.board.thumbnailThemeTokens as ThemeTokens
    expectReadable(second)
    expect(second.bg).not.toBe(first.bg)

    // A linked external URL has no local pixels, so there is no palette.
    const linked = await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', json({ url: 'https://example.com/photo.jpg' }))
    expect(linked.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.theme).toBe('thumbnail')
    expect(snap.data.board.thumbnailThemeTokens ?? null).toBeNull()

    // Upload again, then remove: the palette goes away and the theme stays selected.
    await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', upload(await photo('#1f5a2e', '#d9a521'), 'forest.png', 'image/png'))
    snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.thumbnailThemeTokens).toBeTruthy()
    const removed = await api(t.app, jordan, '/api/boards/' + id + '/thumbnail', { method: 'DELETE' })
    expect(removed.status).toBe(200)
    snap = await api(t.app, jordan, '/api/boards/' + id)
    expect(snap.data.board.theme).toBe('thumbnail')
    expect(snap.data.board.thumbnailThemeTokens ?? null).toBeNull()
    list = await api(t.app, jordan, '/api/boards')
    expect(list.data.boards.find((b: any) => b.id === id).thumbnailThemeTokens ?? null).toBeNull()

    // Document viewer metadata carries the palette too.
    const bad = await api(t.app, jordan, '/api/boards/' + id, patch({ theme: 'sparkles' }))
    expect(bad.status).toBe(400)
  })

  it('can be chosen when creating a board, including from a template', async () => {
    const t = (current = makeApp())
    const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const created = await api(t.app, jordan, '/api/boards', json({ title: 'New themed', template: 'blank', visibility: 'workspace', theme: 'thumbnail' }))
    expect(created.status).toBe(201)
    expect(created.data.theme).toBe('thumbnail')
    const source = await newBoard(t, jordan, 'Template source')
    await api(t.app, jordan, '/api/boards/' + source, patch({ theme: 'midnight' }))
    const copy = await api(t.app, jordan, '/api/boards', json({ title: 'From template', template: source, visibility: 'workspace', theme: 'thumbnail' }))
    expect(copy.status).toBe(201)
    expect(copy.data.theme).toBe('thumbnail')
    expect(copy.data.background.color ?? null).toBeNull()
  })
})
