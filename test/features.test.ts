import { createServer, type IncomingMessage } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/server/config'
import { createCtx } from '../src/server/context'
import { migrationSource } from '../src/server/db/schema'
import { sketchBmp } from '../src/server/util/bmp'
import { moveSchedule } from '../src/shared/schedule'
import { cardMatches } from '../src/shared/boardView'
import { api, asUser, json, login, makeApp } from './helpers'

async function workspace() {
  const t = makeApp()
  const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
  const rileyCookie = await login(t.app, t.password)
  const rileyRes = await api(t.app, rileyCookie, '/api/session/identity', json({ displayName: 'Riley Okonkwo', username: 'riley' }))
  expect(rileyRes.status).toBe(201)
  return { ...t, avery, riley: rileyCookie, rileyId: rileyRes.data.me.id as string }
}

async function boardWithCard(t: Awaited<ReturnType<typeof workspace>>) {
  const created = await api(t.app, t.avery, '/api/boards', json({ title: 'Northwind', template: 'standard' }))
  expect(created.status).toBe(201)
  const boardId = created.data.id as string
  const snap = await api(t.app, t.avery, `/api/boards/${boardId}`)
  const todo = snap.data.lists.find((list: { title: string }) => list.title === 'To Do')
  const wip = snap.data.lists.find((list: { title: string }) => list.title === 'WIP')
  const done = snap.data.lists.find((list: { title: string }) => list.title === 'Done')
  const made = await api(t.app, t.avery, `/api/lists/${todo.id}/cards`, json({ title: 'Sketch the latch' }))
  return { boardId, todo, wip, done, cardId: made.data.cards[0].id as string, labels: snap.data.labels as Array<{ id: string; name: string }> }
}

describe('schedule helpers', () => {
  it('moves a start and due date together', () => {
    const next = moveSchedule({ startAt: '2026-06-01T15:00:00.000Z', dueAt: '2026-06-03T15:00:00.000Z' }, '2026-06-10')
    expect(next.startAt).toBeTruthy()
    expect(next.dueAt).toBeTruthy()
    expect(Date.parse(next.dueAt!) - Date.parse(next.startAt!)).toBe(2 * 86_400_000)
  })
})

describe('board background', () => {
  it('saves a color, replaces it with a compressed image, and removes it', async () => {
    const t = await workspace()
    try {
      const { boardId } = await boardWithCard(t)
      const color = await api(t.app, t.avery, `/api/boards/${boardId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ backgroundColor: '#fcbd56', backgroundFit: 'contain' }),
      })
      expect(color.status).toBe(200)
      expect(color.data.background.color).toBe('#fcbd56')
      expect(color.data.background.fit).toBe('contain')
      expect(color.data.background.imageUrl).toBeNull()
      const events = await t.app.request('/api/events', { headers: { cookie: t.avery } })
      const reader = events.body!.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      const readSome = async () => {
        const { value } = await reader.read()
        buf += decoder.decode(value)
      }
      await readSome()
      expect(buf).toContain('hello')
      const body = new FormData()
      body.append('file', new File([Buffer.from(sketchBmp('copper'))], 'room.bmp', { type: 'image/bmp' }))
      body.append('fit', 'cover')
      const image = await api(t.app, t.avery, `/api/boards/${boardId}/background`, { method: 'POST', body })
      expect(image.status).toBe(200)
      expect(image.data.background.color).toBeNull()
      expect(image.data.background.fit).toBe('cover')
      const file = await t.app.request(image.data.background.imageUrl.split('?')[0], { headers: { cookie: t.avery } })
      expect(file.status).toBe(200)
      expect(file.headers.get('content-type')).toBe('image/jpeg')
      const bytes = Buffer.from(await file.arrayBuffer())
      expect(bytes.length).toBeGreaterThan(100)
      expect(bytes.length).toBeLessThan(sketchBmp('copper').length)
      await readSome()
      expect(buf).toContain('"type":"board"')
      await reader.cancel()
      const cleared = await api(t.app, t.avery, `/api/boards/${boardId}/background`, { method: 'DELETE' })
      expect(cleared.data.background.color).toBeNull()
      expect(cleared.data.background.imageUrl).toBeNull()
      const bad = await api(t.app, t.avery, `/api/boards/${boardId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ backgroundColor: 'yellow' }),
      })
      expect(bad.status).toBe(400)
    } finally {
      t.cleanup()
    }
  })
})

describe('lists, covers, checklists, and links', () => {
  it('stores list color, cover options, checklist owners, and card links', async () => {
    const t = await workspace()
    try {
      const { boardId, todo, cardId } = await boardWithCard(t)
      const painted = await api(t.app, t.avery, `/api/lists/${todo.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ color: '#8a5a00', collapsed: true }),
      })
      expect(painted.data.color).toBe('#8a5a00')
      expect(painted.data.collapsed).toBe(true)
      const cover = await api(t.app, t.avery, `/api/cards/${cardId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ coverColor: '#fcbd56', coverSize: 'compact' }),
      })
      expect(cover.data.coverColor).toBe('#fcbd56')
      expect(cover.data.coverSize).toBe('compact')
      const upload = new FormData()
      upload.append('file', new File([Buffer.from(sketchBmp('spruce'))], 'sketch.bmp', { type: 'image/bmp' }))
      const attached = await api(t.app, t.avery, `/api/cards/${cardId}/attachments`, { method: 'POST', body: upload })
      expect(attached.status).toBe(201)
      const thumb = await t.app.request(`/files/${attached.data.id}/thumb`, { headers: { cookie: t.avery } })
      expect(thumb.status).toBe(200)
      expect(thumb.headers.get('content-type')).toBe('image/jpeg')
      expect(Number(thumb.headers.get('content-length'))).toBeLessThan(sketchBmp('spruce').length / 2)
      const list = await api(t.app, t.avery, `/api/cards/${cardId}/checklists`, json({ title: 'Latch checks' }))
      const item = await api(t.app, t.avery, `/api/checklists/${list.data.id}/items`, json({ text: 'Trace the handle' }))
      const assigned = await api(t.app, t.avery, `/api/check-items/${item.data.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assigneeId: t.rileyId, dueAt: '2026-06-02T17:00:00.000Z' }),
      })
      expect(assigned.data.assigneeId).toBe(t.rileyId)
      expect(assigned.data.dueAt).toContain('2026-06-02')
      const notes = await api(t.app, t.riley, '/api/notifications')
      expect(notes.data.notifications.some((note: { type: string; data: { item?: string } }) => note.type === 'assigned' && note.data.item === 'Trace the handle')).toBe(true)
      const other = await api(t.app, t.avery, '/api/boards', json({ title: 'Other', template: 'blank' }))
      const otherList = (await api(t.app, t.avery, `/api/boards/${other.data.id}/lists`, json({ title: 'Ideas' }))).data.id
      const target = await api(t.app, t.avery, `/api/lists/${otherList}/cards`, json({ title: 'The door study' }))
      const linked = await api(t.app, t.avery, `/api/cards/${cardId}/relations`, json({ cardId: target.data.cards[0].id }))
      expect(linked.status).toBe(201)
      const detail = await api(t.app, t.avery, `/api/cards/${target.data.cards[0].id}`)
      expect(detail.data.backlinks[0].card.title).toBe('Sketch the latch')
      const snap = await api(t.app, t.avery, `/api/boards/${boardId}`)
      expect(snap.data.checks.some((row: { text: string }) => row.text === 'Trace the handle')).toBe(true)
      const saved = await api(t.app, t.avery, `/api/cards/${cardId}/template`, json({}))
      expect(saved.status).toBe(201)
      const from = await api(t.app, t.avery, `/api/lists/${todo.id}/cards`, json({ title: 'Again', templateId: saved.data.id }))
      expect(from.data.cards[0].title).toBe('Again')
    } finally {
      t.cleanup()
    }
  })

  it('filters by every selected label together with owner and due date', async () => {
    const t = await workspace()
    try {
      const { boardId, todo, cardId } = await boardWithCard(t)
      const copper = await api(t.app, t.avery, `/api/boards/${boardId}/labels`, json({ name: 'Copper', color: 'yellow' }))
      const moss = await api(t.app, t.avery, `/api/boards/${boardId}/labels`, json({ name: 'Moss', color: 'lime' }))
      expect(copper.status).toBe(201)
      await api(t.app, t.avery, `/api/boards/${boardId}/members`, json({ memberId: t.rileyId, role: 'member' }))
      await api(t.app, t.avery, `/api/cards/${cardId}/labels`, json({ labelId: copper.data.id }))
      await api(t.app, t.avery, `/api/cards/${cardId}/labels`, json({ labelId: moss.data.id }))
      const member = await api(t.app, t.avery, `/api/cards/${cardId}/members`, json({ memberId: t.rileyId }))
      expect(member.status).toBe(200)
      await api(t.app, t.avery, `/api/cards/${cardId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dueAt: new Date(Date.now() - 3_600_000).toISOString() }),
      })
      const both = await api(t.app, t.avery, `/api/search?label=${copper.data.id}&member=${t.rileyId}&due=overdue&board=${boardId}`)
      expect(both.data.results.map((row: { card: { id: string } }) => row.card.id)).toContain(cardId)
      const missing = await api(t.app, t.avery, `/api/search?label=${moss.data.id}&member=${t.rileyId}&due=later`)
      expect(missing.data.results).toHaveLength(0)
      const snap = await api(t.app, t.avery, `/api/boards/${boardId}`)
      const card = snap.data.cards.find((row: { id: string }) => row.id === cardId)
      expect(cardMatches(card, { q: '', member: t.rileyId, due: 'overdue', files: false, labels: [copper.data.id, moss.data.id] })).toBe(true)
      expect(cardMatches(card, { q: '', member: '', due: '', files: false, labels: [copper.data.id, 'nope'] })).toBe(false)
      void todo
    } finally {
      t.cleanup()
    }
  })
})

describe('jira', () => {
  it('stays hidden until credentials are set', async () => {
    const t = makeApp()
    try {
      const cookie = await asUser(t.app, t.password, 'Avery Chen', 'avery')
      const session = await api(t.app, cookie, '/api/session')
      expect(session.data.jira).toBe(false)
      expect((await api(t.app, cookie, '/api/jira/test', json({}))).status).toBe(404)
      expect((await t.app.request('/api/jira/webhook', json({}))).status).toBe(404)
      const headerMode = makeApp({
        WAYPOINT_AUTH_MODE: 'header',
        JIRA_BASE_URL: 'http://127.0.0.1:9',
        JIRA_EMAIL: 'avery@example.com',
        JIRA_API_TOKEN: 'mock-token-not-a-secret',
        JIRA_WEBHOOK_SECRET: 'hook-secret',
      })
      try {
        const skipped = await headerMode.app.request('/api/jira/webhook', json({}))
        expect(skipped.status).toBe(404)
      } finally {
        headerMode.cleanup()
      }
    } finally {
      t.cleanup()
    }
  })

  it('links, creates, transitions, imports, and accepts a webhook against a local mock', async () => {
    const mock = await mockJira()
    const t = makeApp({
      JIRA_BASE_URL: mock.url,
      JIRA_EMAIL: 'avery@example.com',
      JIRA_API_TOKEN: 'mock-token-not-a-secret',
      JIRA_WEBHOOK_SECRET: 'hook-secret',
    })
    try {
      const hidden = await t.app.request('/api/jira/webhook', json({ issue: { key: 'NOPE' } }))
      expect(hidden.status).toBe(404)
      const cookie = await asUser(t.app, t.password, 'Avery Chen', 'avery')
      expect((await api(t.app, cookie, '/api/session')).data.jira).toBe(true)
      const tested = await api(t.app, cookie, '/api/jira/test', json({}))
      expect(tested.data.displayName).toBe('Mock Jira')
      const { boardId, todo, wip, done, cardId } = await boardWithCard({ ...t, avery: cookie, riley: cookie, rileyId: '' })
      const linked = await api(t.app, cookie, `/api/cards/${cardId}/jira`, json({ key: 'CAB-1' }))
      expect(linked.status).toBe(201)
      expect(linked.data.summary).toBe('Cabin lamp')
      expect(linked.data.status).toBe('To Do')
      const created = await api(t.app, cookie, `/api/cards/${cardId}/jira`, json({ projectKey: 'CAB', issueType: 'Task' }))
      expect(created.data.issueKey).toBe('CAB-9')
      const map = await api(t.app, cookie, `/api/boards/${boardId}/jira`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectKey: 'CAB',
          syncEnabled: true,
          statusMap: { [todo.id]: 'To Do', [wip.id]: 'WIP', [done.id]: 'Done' },
        }),
      })
      expect(map.data.syncEnabled).toBe(true)
      const moved = await api(t.app, cookie, `/api/cards/${cardId}/move`, json({ listId: wip.id, index: 0 }))
      expect(moved.data.listId).toBe(wip.id)
      expect(mock.transitions.some((row) => row.key === 'CAB-1' && row.id === '31')).toBe(true)
      const hook = await t.app.request('/api/jira/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-waypoint-jira-secret': 'hook-secret' },
        body: JSON.stringify({ issue: { key: 'CAB-1', fields: { status: { name: 'Done' } } } }),
      })
      expect(hook.status).toBe(200)
      const after = await api(t.app, cookie, `/api/cards/${cardId}`)
      expect(after.data.listId).toBe(done.id)
      const imported = await api(t.app, cookie, '/api/jira/import', json({ projectKey: 'CAB', title: 'From the mock' }))
      expect(imported.status).toBe(201)
      expect(imported.data.created).toBeGreaterThan(0)
      const bad = await t.app.request('/api/jira/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-waypoint-jira-secret': 'wrong' },
        body: JSON.stringify({ issue: { key: 'CAB-1', fields: { status: { name: 'Done' } } } }),
      })
      expect(bad.status).toBe(404)
    } finally {
      t.cleanup()
      await mock.close()
    }
  })
})

describe('migration', () => {
  it('adds the new columns to an existing database without dropping rows', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'waypoint-mig-'))
    try {
      const config = loadConfig({
        WAYPOINT_PASSWORD: 'correct horse battery',
        WAYPOINT_SEED: 'none',
        WAYPOINT_DATA_DIR: dir,
      })
      const raw = new DatabaseSync(config.dbPath)
      raw.exec(migrationSource(0))
      raw.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)')
      raw.exec('INSERT INTO schema_version (version) VALUES (1)')
      raw.exec(`INSERT INTO workspaces (id, name, created_at) VALUES ('ws_main', 'Kept', '2020-01-01T00:00:00.000Z')`)
      raw.exec(
        `INSERT INTO members (id, workspace_id, username, display_name, initials, color, role, created_at)
         VALUES ('mb_avery', 'ws_main', 'avery', 'Avery Chen', 'AC', '#000000', 'admin', '2020-01-01T00:00:00.000Z')`,
      )
      raw.exec(
        `INSERT INTO boards (id, workspace_id, title, visibility, created_at, updated_at, activity_at)
         VALUES ('bd_old', 'ws_main', 'Existing board', 'workspace', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`,
      )
      raw.exec(
        `INSERT INTO lists (id, board_id, title, position, created_at, updated_at)
         VALUES ('ls_old', 'bd_old', 'To Do', 1, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`,
      )
      raw.exec(
        `INSERT INTO cards (id, board_id, list_id, number, title, position, created_at, updated_at)
         VALUES ('cd_old', 'bd_old', 'ls_old', 1, 'Still here', 1, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')`,
      )
      raw.close()
      const ctx = createCtx(config)
      const board = ctx.db.get<{ title: string; background_fit: string; background_color: string | null }>(
        'SELECT title, background_fit, background_color FROM boards WHERE id = ?',
        ['bd_old'],
      )
      const card = ctx.db.get<{ title: string; cover_size: string }>('SELECT title, cover_size FROM cards WHERE id = ?', ['cd_old'])
      expect(board?.title).toBe('Existing board')
      expect(board?.background_fit).toBe('cover')
      expect(board?.background_color).toBeNull()
      expect(card?.title).toBe('Still here')
      expect(card?.cover_size).toBe('banner')
      ctx.db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function mockJira() {
  const statuses = new Map<string, string>([
    ['CAB-1', 'To Do'],
    ['CAB-2', 'WIP'],
  ])
  const summaries = new Map<string, string>([
    ['CAB-1', 'Cabin lamp'],
    ['CAB-2', 'Door study'],
  ])
  const transitions: Array<{ key: string; id: string }> = []
  const issue = (key: string) => ({
    id: key,
    key,
    fields: {
      summary: summaries.get(key) || key,
      status: { name: statuses.get(key) || 'To Do', statusCategory: { name: 'In Progress' } },
      assignee: { displayName: 'Sam Patel' },
      duedate: '2026-12-20',
      priority: { name: 'Medium' },
    },
  })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const pathName = url.pathname
    if (req.method === 'GET' && pathName.endsWith('/myself')) return send(200, { displayName: 'Mock Jira' })
    if (req.method === 'GET' && pathName.endsWith('/project/search')) {
      return send(200, { values: [{ key: 'CAB', name: 'Cabin' }] })
    }
    if (req.method === 'GET' && /\/project\/CAB$/.test(pathName)) {
      return send(200, { issueTypes: [{ id: '1', name: 'Task', subtask: false }] })
    }
    if (req.method === 'GET' && /\/issue\/(CAB-\d+)\/transitions$/.test(pathName)) {
      return send(200, {
        transitions: [
          { id: '31', name: 'Start', to: { name: 'WIP' } },
          { id: '41', name: 'Finish', to: { name: 'Done' } },
        ],
      })
    }
    const issueMatch = pathName.match(/\/issue\/(CAB-\d+)$/)
    if (req.method === 'GET' && issueMatch) return send(200, issue(issueMatch[1]))
    if (req.method === 'POST' && pathName.endsWith('/search/jql')) {
      return send(200, { issues: [issue('CAB-1'), issue('CAB-2')] })
    }
    if (req.method === 'POST' && pathName.endsWith('/issue')) {
      summaries.set('CAB-9', 'Sketch the latch')
      statuses.set('CAB-9', 'To Do')
      return send(201, { key: 'CAB-9', id: 'CAB-9' })
    }
    const transitionMatch = pathName.match(/\/issue\/(CAB-\d+)\/transitions$/)
    if (req.method === 'POST' && transitionMatch) {
      const body = JSON.parse(await readBody(req)) as { transition?: { id?: string } }
      transitions.push({ key: transitionMatch[1], id: String(body.transition?.id) })
      if (body.transition?.id === '31') statuses.set(transitionMatch[1], 'WIP')
      if (body.transition?.id === '41') statuses.set(transitionMatch[1], 'Done')
      return send(204, {})
    }
    send(404, { error: 'missing' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock jira failed to listen')
  return {
    url: `http://127.0.0.1:${address.port}`,
    transitions,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
