import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import {
  AI_PM_COOLDOWN_MS,
  getAiPmJob,
  resetAiPmState,
  signAiPmWebhookPayload,
  submitAiPmPrompt,
} from '../src/server/services/aiPm'
import type { BusEvent } from '../src/server/events'

const loopback = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
const stranger = { incoming: { socket: { remoteAddress: '10.1.1.1', remotePort: 1, remoteFamily: 'IPv4' } } }

let current: TestApp | null = null
afterEach(() => {
  current?.cleanup()
  current = null
  resetAiPmState()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function setupBoard() {
  const t = (current = makeApp())
  const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan')
  const board = await api(t.app, jordan, '/api/boards', json({ title: 'Launch Plan', template: 'standard', visibility: 'private' }))
  expect(board.status).toBe(201)
  const boardId = board.data.id as string
  return { t, jordan, boardId }
}

describe('AI Project Builder (Timeline & Gantt)', () => {
  it('generates Stripe-style X-Waypoint-Signature HMAC over t.rawJsonBody with trimmed secret', () => {
    const rawBody = JSON.stringify({ requestId: 'aipm_1', boardId: 'bd_1', prompt: 'Build plan' })
    const secret = '  super-secret-key\n'
    const ts = 1766700000
    const res = signAiPmWebhookPayload(rawBody, secret, ts)
    const expectedHex = createHmac('sha256', 'super-secret-key').update(`${ts}.${rawBody}`).digest('hex')
    expect(res.timestamp).toBe(ts)
    expect(res.signature).toBe(expectedHex)
    expect(res.header).toBe(`t=${ts},v1=${expectedHex}`)
  })

  it('validates prompts, enforces viewer 403, creates jobs, and dispatches signed webhooks', async () => {
    const { t, jordan, boardId } = await setupBoard()

    // Empty prompt -> 400
    const empty = await api(t.app, jordan, `/api/boards/${boardId}/ai-pm`, json({ prompt: '   ' }))
    expect(empty.status).toBe(400)

    // Too long prompt -> 400
    const tooLong = await api(t.app, jordan, `/api/boards/${boardId}/ai-pm`, json({ prompt: 'x'.repeat(4001) }))
    expect(tooLong.status).toBe(400)

    // Add a viewer member and confirm they get 403 on POST but 200 on GET
    const viewer = await asUser(t.app, t.password, 'Viewer User', 'viewer')
    const viewerRow = t.ctx.db.get<{ id: string }>('SELECT id FROM members WHERE username = ?', ['viewer'])!
    t.ctx.db.run(
      'INSERT INTO board_members (board_id, member_id, role, added_at) VALUES (?, ?, ?, ?)',
      [boardId, viewerRow.id, 'observer', new Date().toISOString()],
    )
    const viewerPost = await api(t.app, viewer, `/api/boards/${boardId}/ai-pm`, json({ prompt: 'Build plan' }))
    expect(viewerPost.status).toBe(403)
    const viewerGet = await api(t.app, viewer, `/api/boards/${boardId}/ai-pm`)
    expect(viewerGet.status).toBe(200)

    // Signed webhook dispatch with mocked fetch
    const calls: { url: string; sig: string | null; body: string }[] = []
    const mockFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        sig: new Headers(init?.headers).get('X-Waypoint-Signature'),
        body: String(init?.body ?? ''),
      })
      return new Response(JSON.stringify({ ok: true }), { status: 202 })
    }) as typeof fetch

    const events: BusEvent[] = []
    t.ctx.bus.subscribe((e) => events.push(e))

    const jordanRow = t.ctx.db.get<any>('SELECT * FROM members WHERE username = ?', ['jordan'])!
    const nowMs = Date.now()
    const { job, dispatch } = submitAiPmPrompt(
      t.ctx,
      { member: jordanRow, clientId: null },
      boardId,
      'Build a 4-week product launch plan',
      {
        now: nowMs,
        env: {
          WAYPOINT_AI_WEBHOOK_URL: 'https://example.invalid/ai-pm-hook',
          WAYPOINT_AI_WEBHOOK_SECRET: '  test-webhook-secret  ',
        },
        fetchImpl: mockFetch,
      },
    )
    await dispatch

    expect(job.status).toBe('queued')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://example.invalid/ai-pm-hook')
    const parsed = JSON.parse(calls[0].body)
    expect(parsed).toMatchObject({
      requestId: job.id,
      boardId,
      boardName: 'Launch Plan',
      prompt: 'Build a 4-week product launch plan',
      memberId: jordanRow.id,
      memberName: 'Jordan Lee',
    })
    const expectedSig = signAiPmWebhookPayload(calls[0].body, 'test-webhook-secret', Math.floor(nowMs / 1000)).header
    expect(calls[0].sig).toBe(expectedSig)
    expect(events.some((e) => e.type === 'ai_pm_update' && e.boardId === boardId)).toBe(true)

    // Cooldown enforced within 5s
    expect(() =>
      submitAiPmPrompt(t.ctx, { member: jordanRow, clientId: null }, boardId, 'Second prompt too soon', {
        now: nowMs + AI_PM_COOLDOWN_MS - 100,
      }),
    ).toThrow(/Please wait/)

    // Webhook HTTP failure marks job error and emits SSE
    const failFetch: typeof fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch
    const failed = submitAiPmPrompt(
      t.ctx,
      { member: jordanRow, clientId: null },
      boardId,
      'Should fail webhook',
      {
        now: nowMs + AI_PM_COOLDOWN_MS + 100,
        env: {
          WAYPOINT_AI_WEBHOOK_URL: 'https://example.invalid/fail',
          WAYPOINT_AI_WEBHOOK_SECRET: 'secret',
        },
        fetchImpl: failFetch,
      },
    )
    await failed.dispatch
    const updatedJob = getAiPmJob(failed.job.id)!
    expect(updatedJob.status).toBe('error')
    expect(updatedJob.message).toContain('HTTP 500')

    // GET /api/boards/:id/ai-pm lists recent jobs
    const listed = await api(t.app, jordan, `/api/boards/${boardId}/ai-pm`)
    expect(listed.status).toBe(200)
    expect(listed.data.jobs).toHaveLength(2)
  })

  it('enforces loopback-only access on /api/internal/ai-pm-* endpoints', async () => {
    const { t, boardId } = await setupBoard()

    const r1 = await t.app.request(`/api/internal/ai-pm-board/${boardId}`, {}, stranger)
    expect(r1.status).toBe(403)

    const r2 = await t.app.request(
      `/api/internal/ai-pm-board/${boardId}`,
      { headers: { 'x-forwarded-for': '203.0.113.5' } },
      loopback,
    )
    expect(r2.status).toBe(403)

    const r3 = await t.app.request(
      '/api/internal/ai-pm-status',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: 'x', status: 'running' }) },
      stranger,
    )
    expect(r3.status).toBe(403)

    const r4 = await t.app.request(
      '/api/internal/ai-pm-apply',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
        body: JSON.stringify({ boardId, actions: [] }),
      },
      loopback,
    )
    expect(r4.status).toBe(403)

    // Genuine loopback succeeds on board context
    const ok = await t.app.request(`/api/internal/ai-pm-board/${boardId}`, {}, loopback)
    expect(ok.status).toBe(200)
    const ctxData = await ok.json()
    expect(ctxData.boardId).toBe(boardId)
    expect(ctxData.title).toBe('Launch Plan')
    expect(Array.isArray(ctxData.lists)).toBe(true)
    expect(ctxData.lists.length).toBeGreaterThan(0)
  })

  it('applies nested tasks, milestones, FS dependencies, and updates via /api/internal/ai-pm-apply with SSE broadcast', async () => {
    const { t, jordan, boardId } = await setupBoard()

    // Submit a prompt via the HTTP endpoint (returns 202)
    const postRes = await api(t.app, jordan, `/api/boards/${boardId}/ai-pm`, json({ prompt: 'Create launch phases' }))
    expect(postRes.status).toBe(202)
    const requestId = postRes.data.job.id as string

    const events: BusEvent[] = []
    t.ctx.bus.subscribe((e) => events.push(e))

    // Update status to running via internal endpoint
    const statusRes = await t.app.request(
      '/api/internal/ai-pm-status',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId, status: 'running', message: 'Drafting phases and milestones…' }),
      },
      loopback,
    )
    expect(statusRes.status).toBe(200)
    expect(getAiPmJob(requestId)?.status).toBe('running')

    // Apply batch of nested tasks, milestone, dependency, and update
    const applyRes = await t.app.request(
      '/api/internal/ai-pm-apply',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId,
          boardId,
          summary: 'Built 2-phase launch schedule with milestone and dependency',
          actions: [
            { type: 'create_task', key: 'phase1', title: 'Phase 1: Design', startDate: '2026-12-28', dueDate: '2027-01-04' },
            { type: 'create_task', key: 't1', title: 'Wireframes', parentKey: 'phase1', startDate: '2026-12-28', durationDays: 3, percentComplete: 25, description: 'Initial UI specs' },
            { type: 'create_task', key: 't2', title: 'Design Review', parentKey: 'phase1', startDate: '2026-12-31', durationDays: 2 },
            { type: 'create_task', key: 'm1', title: 'Design Freeze', isMilestone: true, startDate: '2027-01-04' },
            { type: 'add_dependency', predecessorKey: 't1', successorKey: 't2', depType: 'FS', lagDays: 0 },
            { type: 'add_dependency', predecessorKey: 't2', successorKey: 'm1', depType: 'FS', lagDays: 1 },
            { type: 'update_task', cardId: 't1', percentComplete: 50 },
          ],
        }),
      },
      loopback,
    )
    expect(applyRes.status).toBe(200)
    const applied = await applyRes.json()
    expect(applied.ok).toBe(true)
    expect(applied.createdCount).toBe(4)
    expect(applied.updatedCount).toBe(1)
    expect(applied.dependencyCount).toBe(2)
    expect(applied.summary).toBe('Built 2-phase launch schedule with milestone and dependency')
    expect(applied.job.status).toBe('done')

    // Verify SSE events emitted both ai_pm_update (done) and board refresh
    expect(events.some((e) => e.type === 'ai_pm_update' && e.boardId === boardId && (e.aiPmJob as any)?.status === 'done')).toBe(true)
    expect(events.some((e) => e.type === 'board' && e.boardId === boardId)).toBe(true)

    // Verify persisted state via internal board context
    const ctxRes = await t.app.request(`/api/internal/ai-pm-board/${boardId}`, {}, loopback)
    const ctxData = await ctxRes.json()
    expect(ctxData.cards).toHaveLength(4)
    const phase1 = ctxData.cards.find((c: any) => c.title === 'Phase 1: Design')
    const t1 = ctxData.cards.find((c: any) => c.title === 'Wireframes')
    const m1 = ctxData.cards.find((c: any) => c.title === 'Design Freeze')
    expect(t1.parentCardId).toBe(phase1.id)
    expect(t1.percentComplete).toBe(50)
    expect(m1.isMilestone).toBe(true)
    expect(ctxData.dependencies).toHaveLength(2)
  })
})
