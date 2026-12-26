import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { resolveFeedbackWebhookUrl } from '../src/server/services/feedbackWebhook'

let t: TestApp | null = null
let server: Server | null = null
const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ['WAYPOINT_FEEDBACK_WEBHOOK_URL', 'WAYPOINT_FEEDBACK_WEBHOOK_SECRET', 'WAYPOINT_FEEDBACK_WEBHOOK_DISABLED', 'UNUSED_LEGACY_SECRET']

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

afterEach(async () => {
  t?.cleanup()
  t = null
  if (server) {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
    delete savedEnv[k]
  }
  vi.restoreAllMocks()
})

interface Received {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
}

async function startMock(handler: (r: Received) => number | 'hang'): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = []
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const r = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body }
      received.push(r)
      const status = handler(r)
      if (status === 'hang') return
      res.statusCode = status
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  return { url: 'http://127.0.0.1:' + port + '/hook', received }
}

async function waitFor(cond: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!cond() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 20))
}

const TEST_SECRET = 'unit-test-webhook-secret'

describe('Feedback webhook push', () => {
  it('is disabled under tests unless a webhook URL is configured explicitly', () => {
    expect(resolveFeedbackWebhookUrl({ NODE_ENV: 'test', WAYPOINT_FEEDBACK_WEBHOOK_SECRET: TEST_SECRET })).toBeNull()
    expect(resolveFeedbackWebhookUrl({ NODE_ENV: 'production' })).toBeNull()
    expect(resolveFeedbackWebhookUrl({ NODE_ENV: 'production', WAYPOINT_FEEDBACK_WEBHOOK_SECRET: TEST_SECRET })).toBe(null)
    expect(resolveFeedbackWebhookUrl({ WAYPOINT_FEEDBACK_WEBHOOK_SECRET: TEST_SECRET, WAYPOINT_FEEDBACK_WEBHOOK_URL: '' })).toBeNull()
    expect(
      resolveFeedbackWebhookUrl({ WAYPOINT_FEEDBACK_WEBHOOK_SECRET: TEST_SECRET, WAYPOINT_FEEDBACK_WEBHOOK_DISABLED: '1' }),
    ).toBeNull()
  })

  it('POSTs the new feedback to the configured webhook with the bearer secret', async () => {
    const mock = await startMock(() => 200)
    setEnv('UNUSED_LEGACY_SECRET', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_SECRET', TEST_SECRET)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_DISABLED', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_URL', mock.url)

    t = makeApp()
    const member = await asUser(t.app, t.password, 'Pat Member', 'pat.member')
    const res = await api(t.app, member, '/api/feedback', json({
      kind: 'bug', title: 'Webhook check', details: 'Please look at this.', pagePath: '/',
    }))
    expect(res.status).toBe(201)
    const fb = res.data.feedback

    await waitFor(() => mock.received.length > 0)
    expect(mock.received.length).toBe(1)
    const got = mock.received[0]
    expect(got.method).toBe('POST')
    expect(got.url).toBe('/hook')
    expect(String(got.headers['content-type'])).toContain('application/json')
    expect(got.headers.authorization === 'Bearer ' + TEST_SECRET).toBe(true)
    expect(JSON.parse(got.body)).toEqual({
      event: 'feedback.created',
      id: fb.id,
      category: 'bug',
      title: 'Webhook check',
      message: 'Please look at this.',
      boardId: null,
      submitterName: 'Pat Member',
      submitterEmail: fb.submitterEmail ?? null,
      createdAt: fb.createdAt,
    })
  })

  it('still returns 201 and saves the row when the webhook returns an error', async () => {
    const mock = await startMock(() => 500)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    setEnv('UNUSED_LEGACY_SECRET', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_SECRET', TEST_SECRET)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_DISABLED', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_URL', mock.url)

    t = makeApp()
    const member = await asUser(t.app, t.password, 'Pat Member', 'pat.member')
    const res = await api(t.app, member, '/api/feedback', json({ kind: 'feature', title: 'Still saved', details: 'Even if push fails.' }))
    expect(res.status).toBe(201)
    await waitFor(() => mock.received.length > 0 && errSpy.mock.calls.length > 0)
    expect(mock.received.length).toBe(1)
    expect(t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM feedback WHERE id = ?', [res.data.feedback.id])!.n).toBe(1)
    const logged = errSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('HTTP 500')
    expect(logged.includes(TEST_SECRET)).toBe(false)
  })

  it('still returns 201 promptly and saves the row when the webhook is unreachable', async () => {
    // Grab a free port, then close it so connections are refused.
    const tmp = await startMock(() => 200)
    const deadUrl = tmp.url
    server!.closeAllConnections?.()
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    setEnv('UNUSED_LEGACY_SECRET', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_SECRET', TEST_SECRET)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_DISABLED', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_URL', deadUrl)

    t = makeApp()
    const member = await asUser(t.app, t.password, 'Pat Member', 'pat.member')
    const started = Date.now()
    const res = await api(t.app, member, '/api/feedback', json({ kind: 'bug', title: 'Unreachable', details: 'Webhook is down.' }))
    expect(Date.now() - started).toBeLessThan(3000)
    expect(res.status).toBe(201)
    expect(t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM feedback WHERE id = ?', [res.data.feedback.id])!.n).toBe(1)
    await waitFor(() => errSpy.mock.calls.length > 0)
    const logged = errSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('[feedback-webhook] delivery failed')
    expect(logged.includes(TEST_SECRET)).toBe(false)
  })

  it('does not wait for a hanging webhook before answering the user', async () => {
    const mock = await startMock(() => 'hang')
    setEnv('UNUSED_LEGACY_SECRET', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_SECRET', TEST_SECRET)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_DISABLED', undefined)
    setEnv('WAYPOINT_FEEDBACK_WEBHOOK_URL', mock.url)

    t = makeApp()
    const member = await asUser(t.app, t.password, 'Pat Member', 'pat.member')
    const started = Date.now()
    const res = await api(t.app, member, '/api/feedback', json({ kind: 'bug', title: 'Slow hook', details: 'Webhook hangs.' }))
    expect(Date.now() - started).toBeLessThan(3000)
    expect(res.status).toBe(201)
    await waitFor(() => mock.received.length > 0)
    expect(mock.received.length).toBe(1)
  })
})
