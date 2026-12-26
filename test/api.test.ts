import { describe, expect, it } from 'vitest'
import { api, asUser, json, login, makeApp } from './helpers'
import { sketchBmp } from '../src/server/util/bmp'

async function workspace() {
  const t = makeApp()
  const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
  const rileyCookie = await login(t.app, t.password)
  const rileyRes = await api(t.app, rileyCookie, '/api/session/identity', json({ displayName: 'Riley Okonkwo', username: 'riley' }))
  expect(rileyRes.status).toBe(201)
  return { ...t, avery, riley: rileyCookie }
}

describe('auth gate', () => {
  it('blocks every API until the site password and an identity are set', async () => {
    const t = makeApp()
    try {
      expect((await t.app.request('/api/boards')).status).toBe(401)
      expect((await t.app.request('/api/session')).status).toBe(401)
      const bad = await t.app.request('/login', json({ password: 'nope' }))
      expect(bad.status).toBe(401)
      const cookie = await login(t.app, t.password)
      const pending = await api(t.app, cookie, '/api/session')
      expect(pending.status).toBe(200)
      expect(pending.data.me).toBeNull()
      expect((await api(t.app, cookie, '/api/boards')).status).toBe(401)
      const me = await api(t.app, cookie, '/api/session/identity', json({ displayName: 'Avery Chen', username: 'avery' }))
      expect(me.data.me.role).toBe('admin')
      expect(me.data.me.username).toBe('avery')
      expect((await api(t.app, cookie, '/healthz')).status).toBe(200)
    } finally {
      t.cleanup()
    }
  })

  it('accepts a password hash from the environment', async () => {
    const { hashPassword } = await import('../src/server/auth')
    const t = makeApp({ WAYPOINT_PASSWORD: '', WAYPOINT_PASSWORD_HASH: hashPassword('from-the-env') })
    try {
      expect((await t.app.request('/login', json({ password: 'from-the-env' }))).status).toBe(200)
      expect((await t.app.request('/login', json({ password: 'other' }))).status).toBe(401)
    } finally {
      t.cleanup()
    }
  })
})

describe('boards, lists, and cards', () => {
  it('supports the program template, moves, archive, copy, and private boards', async () => {
    const t = await workspace()
    try {
      const created = await api(t.app, t.avery, '/api/boards', json({
        title: 'Northwind',
        template: 'standard',
        includeSidelined: true,
        visibility: 'workspace',
      }))
      expect(created.status).toBe(201)
      const boardId = created.data.id
      const snap = await api(t.app, t.avery, `/api/boards/${boardId}`)
      expect(snap.data.lists.map((l: { title: string }) => l.title)).toEqual([
        'Assumptions and Requirements',
        'Collateral',
        'To Do',
        'WIP',
        'Ready for Review',
        'Done',
        'Sidelined',
      ])
      const todo = snap.data.lists[2].id
      const wip = snap.data.lists[3].id
      const made = await api(t.app, t.avery, `/api/lists/${todo}/cards`, json({ title: 'Sketch the latch\nMeasure the door' }))
      expect(made.data.cards).toHaveLength(2)
      expect(made.data.cards[0].number).toBe(1)
      const cardId = made.data.cards[0].id
      const moved = await api(t.app, t.avery, `/api/cards/${cardId}/move`, json({ listId: wip, index: 0 }))
      expect(moved.data.listId).toBe(wip)
      const renamed = await api(t.app, t.avery, `/api/lists/${todo}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: t.avery }, body: JSON.stringify({ title: 'Up next' }) })
      expect(renamed.data.title).toBe('Up next')
      const reordered = await api(t.app, t.avery, `/api/lists/${wip}/move`, json({ index: 0 }))
      expect(reordered.status).toBe(200)
      const archived = await api(t.app, t.avery, `/api/cards/${cardId}/archive`, json({}))
      expect(archived.data.archivedAt).toBeTruthy()
      const restored = await api(t.app, t.avery, `/api/cards/${cardId}/restore`, json({}))
      expect(restored.data.archivedAt).toBeNull()
      const detail = await api(t.app, t.avery, `/api/cards/${cardId}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: t.avery }, body: JSON.stringify({
        description: 'Please review @riley',
        dueAt: new Date(Date.now() + 3_600_000).toISOString(),
        startAt: new Date(Date.now() - 3_600_000).toISOString(),
        dueComplete: false,
      }) })
      expect(detail.status).toBe(200)
      const badDates = await api(t.app, t.avery, `/api/cards/${cardId}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: t.avery }, body: JSON.stringify({
        startAt: new Date(Date.now() + 86_400_000).toISOString(),
        dueAt: new Date(Date.now() - 86_400_000).toISOString(),
      }) })
      expect(badDates.status).toBe(400)

      const list = await api(t.app, t.avery, `/api/cards/${cardId}/checklists`, json({ title: 'Checks' }))
      expect(list.status).toBe(201)
      const item = await api(t.app, t.avery, `/api/checklists/${list.data.id}/items`, json({ text: 'Photograph it' }))
      const toggled = await api(t.app, t.avery, `/api/check-items/${item.data.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: t.avery }, body: JSON.stringify({ checked: true }) })
      expect(toggled.data.checked).toBe(true)
      const second = await api(t.app, t.avery, `/api/cards/${cardId}/checklists`, json({ title: 'Notes' }))
      expect(second.status).toBe(201)

      const comment = await api(t.app, t.avery, `/api/cards/${cardId}/comments`, json({ body: 'Looks good @riley' }))
      expect(comment.status).toBe(201)
      const rileyNotes = await api(t.app, t.riley, '/api/notifications')
      expect(rileyNotes.data.notifications.some((n: { type: string }) => n.type === 'mention')).toBe(true)

      const assigned = await api(t.app, t.avery, `/api/cards/${cardId}/members`, json({ memberId: (await api(t.app, t.riley, '/api/session')).data.me.id }))
      expect(assigned.data.memberIds).toContain((await api(t.app, t.riley, '/api/session')).data.me.id)

      const full = await api(t.app, t.avery, `/api/cards/${cardId}`)
      expect(full.data.checklists).toHaveLength(2)
      expect(full.data.comments).toHaveLength(1)
      expect(full.data.counts.checkItemsChecked).toBe(1)

      const copy = await api(t.app, t.avery, `/api/boards/${boardId}/copy`, json({ title: 'Northwind copy', includeCards: true }))
      expect(copy.status).toBe(201)
      const copied = await api(t.app, t.avery, `/api/boards/${copy.data.id}`)
      expect(copied.data.cards.length).toBeGreaterThan(0)
      expect(copied.data.lists.map((l: { title: string }) => l.title)).toContain('Assumptions and Requirements')

      const activity = await api(t.app, t.avery, `/api/boards/${boardId}/activity`)
      expect(activity.data.entries.some((e: { type: string }) => e.type === 'card_moved')).toBe(true)
      expect(activity.data.entries.some((e: { type: string }) => e.type === 'comment_added')).toBe(true)

      const priv = await api(t.app, t.avery, '/api/boards', json({ title: 'Quiet', template: 'blank', visibility: 'private' }))
      const hidden = await api(t.app, t.riley, `/api/boards/${priv.data.id}`)
      expect(hidden.status).toBe(404)
      const visible = await api(t.app, t.riley, '/api/boards')
      expect(visible.data.boards.some((b: { id: string }) => b.id === boardId)).toBe(true)
      expect(visible.data.boards.some((b: { id: string }) => b.id === priv.data.id)).toBe(false)

      await api(t.app, t.avery, `/api/boards/${boardId}/archive`, json({}))
      const open = await api(t.app, t.avery, '/api/boards?archived=exclude')
      expect(open.data.boards.some((b: { id: string }) => b.id === boardId)).toBe(false)
      await api(t.app, t.avery, `/api/boards/${boardId}/restore`, json({}))
      const again = await api(t.app, t.avery, `/api/boards/${boardId}`)
      expect(again.data.board.archivedAt).toBeNull()
    } finally {
      t.cleanup()
    }
  })
})

describe('attachments, search, and due reminders', () => {
  it('stores an image cover, a link, and finds cards with filters', async () => {
    const t = await workspace()
    try {
      const board = await api(t.app, t.avery, '/api/boards', json({ title: 'Search me', template: 'standard' }))
      const snap = await api(t.app, t.avery, `/api/boards/${board.data.id}`)
      const listId = snap.data.lists[2].id
      const card = (await api(t.app, t.avery, `/api/lists/${listId}/cards`, json({ title: 'Cabin photo study' }))).data.cards[0]
      const riley = (await api(t.app, t.riley, '/api/session')).data.me
      const file = new File([Buffer.from(sketchBmp('ink'))], 'study.bmp', { type: 'image/bmp' })
      const form = new FormData()
      form.set('file', file)
      const uploaded = await t.app.request(`/api/cards/${card.id}/attachments`, { method: 'POST', body: form, headers: { cookie: t.avery } })
      expect(uploaded.status).toBe(201)
      const attachment = await uploaded.json()
      expect(attachment.isImage).toBe(true)
      const after = await api(t.app, t.avery, `/api/cards/${card.id}`)
      expect(after.data.cover.attachmentId).toBe(attachment.id)
      const bytes = await t.app.request('/' + attachment.url, { headers: { cookie: t.avery } })
      expect(bytes.status).toBe(200)
      expect(bytes.headers.get('content-type')).toContain('image/bmp')
      const blocked = await t.app.request('/' + attachment.url)
      expect(blocked.status).toBe(401)
      const link = await api(t.app, t.avery, `/api/cards/${card.id}/links`, json({ url: 'https://example.com/spec', name: 'Spec' }))
      expect(link.data.kind).toBe('link')

      await api(t.app, t.avery, `/api/cards/${card.id}/comments`, json({ body: 'The wool swatch is warmer' }))
      const checklist = await api(t.app, t.avery, `/api/cards/${card.id}/checklists`, json({ title: 'Materials' }))
      await api(t.app, t.avery, `/api/checklists/${checklist.data.id}/items`, json({ text: 'Spruce vinyl sample' }))
      await api(t.app, t.avery, `/api/cards/${card.id}/members`, json({ memberId: riley.id }))
      await api(t.app, t.avery, `/api/cards/${card.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: t.avery }, body: JSON.stringify({ dueAt: new Date(Date.now() - 3_600_000).toISOString() }) })

      const byComment = await api(t.app, t.avery, '/api/search?q=wool')
      expect(byComment.data.results.map((r: { card: { id: string } }) => r.card.id)).toContain(card.id)
      const byItem = await api(t.app, t.avery, '/api/search?q=vinyl')
      expect(byItem.data.results).toHaveLength(1)
      expect(byItem.data.results[0].snippet.field).toBe('checklist')
      const byMember = await api(t.app, t.avery, `/api/search?member=${riley.id}`)
      expect(byMember.data.results.map((r: { card: { id: string } }) => r.card.id)).toContain(card.id)
      const overdue = await api(t.app, t.avery, '/api/search?due=overdue')
      expect(overdue.data.results.map((r: { card: { id: string } }) => r.card.id)).toContain(card.id)
      const withFile = await api(t.app, t.avery, '/api/search?hasAttachment=1')
      expect(withFile.data.results.map((r: { card: { id: string } }) => r.card.id)).toContain(card.id)
      const inList = await api(t.app, t.avery, `/api/search?list=${encodeURIComponent('To Do')}`)
      expect(inList.data.results.map((r: { card: { id: string } }) => r.card.id)).toContain(card.id)

      await api(t.app, t.avery, `/api/cards/${card.id}/archive`, json({}))
      const hidden = await api(t.app, t.avery, '/api/search?q=Cabin')
      expect(hidden.data.results).toHaveLength(0)
      const archived = await api(t.app, t.avery, '/api/search?q=Cabin&archived=only')
      expect(archived.data.results).toHaveLength(1)

      const { runDueJob } = await import('../src/server/services/notifications')
      await api(t.app, t.avery, `/api/cards/${card.id}/restore`, json({}))
      const created = runDueJob(t.ctx)
      expect(created).toBeGreaterThan(0)
      const notes = await api(t.app, t.riley, '/api/notifications')
      expect(notes.data.notifications.some((n: { type: string }) => n.type === 'overdue' || n.type === 'assigned')).toBe(true)
      const read = await api(t.app, t.riley, '/api/notifications/read', json({ all: true }))
      expect(read.data.unread).toBe(0)

      const roll = await api(t.app, t.avery, '/api/rollup')
      const todo = roll.data.columns.find((col: { stage: string }) => col.stage === 'todo')
      expect(todo.total).toBeGreaterThan(0)
    } finally {
      t.cleanup()
    }
  })
})

describe('header sign-in', () => {
  it('provisions a member from a trusted proxy header and ignores other peers', async () => {
    const t = makeApp({
      WAYPOINT_AUTH_MODE: 'header',
      WAYPOINT_PASSWORD: '',
      WAYPOINT_TRUSTED_PROXIES: '127.0.0.1',
      WAYPOINT_ADMINS: 'avery',
    })
    const peer = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }
    const stranger = { incoming: { socket: { remoteAddress: '10.1.1.1', remotePort: 1, remoteFamily: 'IPv4' } } }
    try {
      const ok = await t.app.request('/api/session', { headers: { 'x-forwarded-user': 'Avery.Chen@example.com', 'x-waypoint-name': 'Avery Chen' } }, peer)
      expect(ok.status).toBe(200)
      const body = await ok.json()
      expect(body.me.username).toBe('avery.chen')
      expect(body.me.role).toBe('admin')
      const denied = await t.app.request('/api/session', { headers: { 'x-forwarded-user': 'avery.chen' } }, stranger)
      expect(denied.status).toBe(401)
    } finally {
      t.cleanup()
    }
  })
})
