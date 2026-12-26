import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import {
  MIRO_SYNC_ACTIVITY_THROTTLE_MS,
  getMiroSyncStatus,
  recordMiroSyncComplete,
  resetMiroSyncState,
  triggerMiroSync,
  triggerMiroSyncFromActivity,
} from '../src/server/services/miroSync'

const SYNCED = 'bd_syncdemo0001'
const loopback = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
const tick = () => new Promise((r) => setTimeout(r, 30))

let t: TestApp | null = null
beforeEach(() => {
  process.env.WAYPOINT_SYNC_BOARD_IDS = 'bd_syncdemo0001'
})

afterEach(() => {
  delete process.env.WAYPOINT_SYNC_BOARD_IDS
  t?.cleanup()
  t = null
  resetMiroSyncState()
})

async function setup() {
  t = makeApp()
  const cookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
  const created = await api(t.app, cookie, '/api/boards', json({ title: 'Synced Demo Board', template: 'standard', visibility: 'workspace' }))
  const oldId = created.data.id as string
  t.ctx.db.exec('PRAGMA foreign_keys = OFF')
  t.ctx.db.run('UPDATE boards SET id = ? WHERE id = ?', [SYNCED, oldId])
  for (const table of ['lists', 'cards', 'labels', 'board_members', 'activity']) {
    try {
      t.ctx.db.run('UPDATE ' + table + ' SET board_id = ? WHERE board_id = ?', [SYNCED, oldId])
    } catch {
      /* no board_id */
    }
  }
  t.ctx.db.exec('PRAGMA foreign_keys = ON')
  const snap = await api(t.app, cookie, '/api/boards/' + SYNCED)
  expect(snap.status).toBe(200)
  await tick()
  resetMiroSyncState()
  return { t, cookie, listId: snap.data.lists[0].id as string }
}

describe('miro sync from board activity', () => {
  it('fires at most once every 60 seconds and skips while a sync is running', async () => {
    const { t } = await setup()
    let sent = 0
    const deliver = async () => {
      sent++
      return true
    }
    const base = Date.now()
    expect((await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'board opened', { now: base, deliver })).triggered).toBe(true)
    expect(getMiroSyncStatus(SYNCED).state).toBe('syncing')
    // Still running: skipped even after the throttle window.
    expect((await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'card moved', { now: base + MIRO_SYNC_ACTIVITY_THROTTLE_MS + 1, deliver })).reason).toBe('syncing')
    recordMiroSyncComplete(t.ctx, SYNCED, { status: 'ok' }, base + 1000)
    // Finished, but inside 60 s of completion: skipped so completion reloads cannot loop.
    expect((await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'board opened', { now: base + 2000, deliver })).reason).toBe('recently-completed')
    const later = base + 1000 + MIRO_SYNC_ACTIVITY_THROTTLE_MS
    expect((await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'card updated', { now: later, deliver })).triggered).toBe(true)
    recordMiroSyncComplete(t.ctx, SYNCED, { status: 'ok' }, later + 100)
    expect((await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'card updated', { now: later + MIRO_SYNC_ACTIVITY_THROTTLE_MS - 1, deliver })).triggered).toBe(false)
    expect(sent).toBe(2)
    expect((await triggerMiroSyncFromActivity(t.ctx, 'bd_other', 'board opened', { deliver })).reason).toBe('not-synced-board')
  })

  it('keeps the manual button cooldown independent of activity syncs', async () => {
    const { t } = await setup()
    const deliver = async () => true
    const base = Date.now()
    await triggerMiroSyncFromActivity(t.ctx, SYNCED, 'board opened', { now: base, deliver })
    recordMiroSyncComplete(t.ctx, SYNCED, { status: 'ok' }, base + 100)
    const manual = await triggerMiroSync(t.ctx, SYNCED, 'Jordan', { now: base + 200, deliver })
    expect(manual.triggered).toBe(true)
    expect(manual.cooldown).toBe(false)
    const again = await triggerMiroSync(t.ctx, SYNCED, 'Jordan', { now: base + 5000, deliver })
    expect(again.cooldown).toBe(true)
  })

  it('starts a sync when the board is opened or a card changes, but never from completion reports', async () => {
    const { t, cookie, listId } = await setup()
    const opened = await api(t.app, cookie, '/api/boards/' + SYNCED)
    expect(opened.status).toBe(200)
    await tick()
    // Tests never deliver the webhook, so a started sync ends in the "could not be delivered" error.
    const afterOpen = getMiroSyncStatus(SYNCED)
    expect(afterOpen.lastTriggeredAt).toBeTruthy()
    expect(afterOpen.triggeredBy).toBe('activity: board opened')

    resetMiroSyncState()
    const card = await api(t.app, cookie, '/api/lists/' + listId + '/cards', json({ title: 'Activity card' }))
    expect(card.status).toBe(201)
    await tick()
    expect(getMiroSyncStatus(SYNCED).triggeredBy).toBe('activity: card created')

    resetMiroSyncState()
    const done = await t.app.request(
      '/api/internal/miro-sync-complete',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boardId: SYNCED, status: 'ok', summary: 'done' }) },
      loopback,
    )
    expect(done.status).toBe(200)
    await tick()
    const afterDone = getMiroSyncStatus(SYNCED)
    expect(afterDone.state).toBe('idle')
    expect(afterDone.lastTriggeredAt).toBeNull()

    // The tab reloads the board right after completion: that must not start another sync.
    await api(t.app, cookie, '/api/boards/' + SYNCED)
    await tick()
    expect(getMiroSyncStatus(SYNCED).state).toBe('idle')
    expect(getMiroSyncStatus(SYNCED).lastTriggeredAt).toBeNull()
  })
})
