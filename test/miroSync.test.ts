import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import {
  MIRO_SYNC_COOLDOWN_MS,
  getMiroSyncStatus,
  recordMiroSyncComplete,
  resetMiroSyncState,
  resolveMiroSyncWebhookUrl,
  triggerMiroSync,
} from '../src/server/services/miroSync'
import type { BusEvent } from '../src/server/events'

const SYNCED = 'bd_syncdemo0001'
const loopback = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
const stranger = { incoming: { socket: { remoteAddress: '10.1.1.1', remotePort: 1, remoteFamily: 'IPv4' } } }

let t: TestApp | null = null
beforeEach(() => {
  process.env.WAYPOINT_SYNC_BOARD_IDS = 'bd_syncdemo0001'
})

afterEach(() => {
  delete process.env.WAYPOINT_SYNC_BOARD_IDS
  t?.cleanup()
  t = null
  resetMiroSyncState()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function setup() {
  t = makeApp()
  const cookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
  const created = await api(t.app, cookie, '/api/boards', json({ title: 'SYNCED Mockup Build', template: 'standard', visibility: 'workspace' }))
  expect(created.status).toBe(201)
  const other = created.data.id as string
  t.ctx.db.exec('PRAGMA foreign_keys = OFF')
  t.ctx.db.run('UPDATE boards SET id = ? WHERE id = ?', [SYNCED, other])
  for (const table of ['lists', 'cards', 'labels', 'board_members', 'activity']) {
    try {
      t.ctx.db.run('UPDATE ' + table + ' SET board_id = ? WHERE board_id = ?', [SYNCED, other])
    } catch {
      /* table may not have board_id */
    }
  }
  t.ctx.db.exec('PRAGMA foreign_keys = ON')
  const second = await api(t.app, cookie, '/api/boards', json({ title: 'Other board', template: 'standard', visibility: 'workspace' }))
  expect(second.status).toBe(201)
  return { t, cookie, otherId: second.data.id as string }
}

describe('miro sync status', () => {
  it('reports enabled only for the synced board and requires sign-in', async () => {
    const { t, cookie, otherId } = await setup()
    const on = await api(t.app, cookie, '/api/boards/' + SYNCED + '/miro-sync')
    expect(on.status).toBe(200)
    expect(on.data.enabled).toBe(true)
    expect(on.data.state).toBe('idle')
    const off = await api(t.app, cookie, '/api/boards/' + otherId + '/miro-sync')
    expect(off.status).toBe(200)
    expect(off.data.enabled).toBe(false)
    const anon = await t.app.request('/api/boards/' + SYNCED + '/miro-sync')
    expect(anon.status).toBe(401)
    const missing = await api(t.app, cookie, '/api/boards/bd_doesnotexist/miro-sync')
    expect(missing.status).toBe(404)
  })

  it('does not call the real webhook from tests', () => {
    expect(resolveMiroSyncWebhookUrl({ NODE_ENV: 'test', WAYPOINT_SYNC_WEBHOOK_SECRET: 'x' })).toBeNull()
  })
})

describe('miro sync trigger', () => {
  it('marks syncing, sends one signed webhook, and enforces the cooldown', async () => {
    const { t } = await setup()
    const base = Date.now()
    const sent: unknown[] = []
    const deliver = async (p: unknown) => {
      sent.push(p)
      return true
    }
    const events: BusEvent[] = []
    t.ctx.bus.subscribe((e) => events.push(e))
    const first = await triggerMiroSync(t.ctx, SYNCED, 'Jordan Lee', { now: base, deliver })
    expect(first.triggered).toBe(true)
    expect(first.status.state).toBe('syncing')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ event: 'miro_sync_requested', boardId: SYNCED, triggeredBy: 'Jordan Lee' })
    const again = await triggerMiroSync(t.ctx, SYNCED, 'Jordan Lee', { now: base + MIRO_SYNC_COOLDOWN_MS - 1, deliver })
    expect(again.triggered).toBe(false)
    expect(again.cooldown).toBe(true)
    expect(sent).toHaveLength(1)
    const later = await triggerMiroSync(t.ctx, SYNCED, 'Jordan Lee', { now: base + MIRO_SYNC_COOLDOWN_MS, deliver })
    expect(later.triggered).toBe(true)
    expect(sent).toHaveLength(2)
    expect(events.filter((e) => e.type === 'miro-sync' && e.boardId === SYNCED).length).toBeGreaterThanOrEqual(2)
  })

  it('signs the webhook with a bearer token like the feedback webhook', async () => {
    const { t } = await setup()
    const calls: { url: string; auth: string | null; body: string }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init.headers).get('authorization'), body: String(init.body) })
      return new Response('{}', { status: 200 })
    })
    const r = await triggerMiroSync(t.ctx, SYNCED, 'Jordan', {
      env: { WAYPOINT_SYNC_WEBHOOK_URL: 'https://example.invalid/hook', WAYPOINT_SYNC_WEBHOOK_SECRET: 'test-secret' },
    })
    expect(r.status.state).toBe('syncing')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://example.invalid/hook')
    expect(calls[0].auth).toBe('Bearer test-secret')
    expect(JSON.parse(calls[0].body).event).toBe('miro_sync_requested')
  })

  it('rejects POST from embed links and on boards without Miro sync', async () => {
    const { t, cookie, otherId } = await setup()
    const embed = await api(t.app, cookie, '/api/boards/' + SYNCED + '/miro-sync', { method: 'POST', headers: { 'x-embed-token': 'abc' } })
    expect(embed.status).toBe(401)
    const other = await api(t.app, cookie, '/api/boards/' + otherId + '/miro-sync', { method: 'POST' })
    expect(other.status).toBe(400)
    const anon = await t.app.request('/api/boards/' + SYNCED + '/miro-sync', { method: 'POST' })
    expect(anon.status).toBe(401)
  })

  it('starts a sync through the endpoint without reaching the real webhook', async () => {
    const { t, cookie } = await setup()
    const res = await api(t.app, cookie, '/api/boards/' + SYNCED + '/miro-sync', { method: 'POST' })
    expect([200, 202]).toContain(res.status)
    // Under tests no webhook secret/URL is used, so delivery fails and the status says so.
    expect(res.data.triggered).toBe(true)
    const again = await api(t.app, cookie, '/api/boards/' + SYNCED + '/miro-sync', { method: 'POST' })
    expect(again.data.cooldown).toBe(true)
  })
})

describe('miro sync completion (localhost only)', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

  it('accepts a loopback request, records the result, and broadcasts refresh events', async () => {
    const { t } = await setup()
    const events: BusEvent[] = []
    t.ctx.bus.subscribe((e) => events.push(e))
    const res = await t.app.request('/api/internal/miro-sync-complete', post({ boardId: SYNCED, status: 'ok', summary: 'Boards match', changed: false }), loopback)
    expect(res.status).toBe(200)
    const status = getMiroSyncStatus(SYNCED)
    expect(status.state).toBe('idle')
    expect(status.lastSummary).toBe('Boards match')
    expect(status.lastSyncedAt).toBeTruthy()
    expect(events.some((e) => e.type === 'miro-sync' && e.boardId === SYNCED)).toBe(true)
    expect(events.some((e) => e.type === 'board' && e.boardId === SYNCED)).toBe(true)
  })

  it('records failures as error without reloading as a success', async () => {
    const { t } = await setup()
    const res = await t.app.request('/api/internal/miro-sync-complete', post({ boardId: SYNCED, status: 'error', error: 'boom' }), loopback)
    expect(res.status).toBe(200)
    expect(getMiroSyncStatus(SYNCED).state).toBe('error')
    expect(getMiroSyncStatus(SYNCED).lastError).toBe('boom')
  })

  it('rejects non-loopback peers and any forwarded/tunnel headers', async () => {
    const { t } = await setup()
    const body = { boardId: SYNCED, status: 'ok' }
    expect((await t.app.request('/api/internal/miro-sync-complete', post(body), stranger)).status).toBe(403)
    expect((await t.app.request('/api/internal/miro-sync-complete', post(body))).status).toBe(403)
    expect((await t.app.request('/api/internal/miro-sync-complete', post(body, { 'x-forwarded-for': '203.0.113.9' }), loopback)).status).toBe(403)
    expect((await t.app.request('/api/internal/miro-sync-complete', post(body, { 'cf-connecting-ip': '203.0.113.9' }), loopback)).status).toBe(403)
    expect(getMiroSyncStatus(SYNCED).lastSyncedAt).toBeNull()
  })

  it('streams the miro-sync event with its status over SSE', async () => {
    const { t, cookie } = await setup()
    const res = await t.app.request('/api/events', { headers: { cookie } })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let text = decoder.decode((await reader.read()).value)
    recordMiroSyncComplete(t.ctx, SYNCED, { status: 'ok', summary: 'done' })
    const deadline = Date.now() + 3000
    while (!text.includes('"type":"board"') && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 500))])
      if (chunk && chunk.value) text += decoder.decode(chunk.value)
    }
    await reader.cancel()
    expect(text).toContain('"type":"miro-sync"')
    expect(text).toContain('"lastSummary":"done"')
    expect(text).toContain('"type":"board"')
  })
})
