import { describe, expect, it } from 'vitest'
import { api, json, login, makeApp } from './helpers'

type T = ReturnType<typeof makeApp>

async function join(t: T, displayName: string, username: string) {
  const cookie = await login(t.app, t.password)
  const res = await api(t.app, cookie, '/api/session/identity', json({ displayName, username }))
  expect(res.status).toBe(201)
  return { cookie, id: res.data.me.id as string }
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})

/** Avery joins first, so is the workspace admin. Riley is a plain member. */
async function setup() {
  const t = makeApp()
  const avery = await join(t, 'Avery Chen', 'avery')
  const riley = await join(t, 'Riley Okonkwo', 'riley')
  const board = await api(t.app, avery.cookie, '/api/boards', json({ title: 'Ops board', template: 'standard', visibility: 'private' }))
  expect(board.status).toBe(201)
  const boardId = board.data.id as string
  const other = await api(t.app, avery.cookie, '/api/boards', json({ title: 'Second board', template: 'standard', visibility: 'workspace' }))
  return { t, avery, riley, boardId, otherBoardId: other.data.id as string }
}

async function addUser(t: T, cookie: string, body: Record<string, unknown>) {
  return api(t.app, cookie, '/api/admin/users', json(body))
}

describe('Admin Console', () => {
  it('blocks non-admins (403), unauthenticated callers and embed tokens (401)', async () => {
    const { t, avery, riley, boardId } = await setup()
    try {
      expect((await api(t.app, riley.cookie, '/api/admin/users')).status).toBe(403)
      expect((await api(t.app, riley.cookie, '/api/admin/audit')).status).toBe(403)
      expect((await api(t.app, riley.cookie, '/api/admin/users', json({ displayName: 'X', email: 'x@example.com' }))).status).toBe(403)
      const anon = await t.app.request('/api/admin/users')
      expect(anon.status).toBe(401)
      // A valid embed token never opens the admin API, with or without a session cookie.
      const embed = await api(t.app, avery.cookie, '/api/boards/' + boardId + '/embed', { method: 'POST' })
      const token = embed.data?.token ?? 'tok'
      const viaHeader = await t.app.request('/api/admin/users', { headers: { 'x-embed-token': token } })
      expect(viaHeader.status).toBe(401)
      const withCookie = await api(t.app, avery.cookie, '/api/admin/users', { headers: { 'x-embed-token': token } })
      expect(withCookie.status).toBe(401)
      const viaQuery = await t.app.request('/api/admin/users?token=' + encodeURIComponent(token))
      expect(viaQuery.status).toBe(401)
      expect((await api(t.app, avery.cookie, '/api/admin/users')).status).toBe(200)
    } finally {
      t.cleanup()
    }
  })

  it('adds a user with board access and rejects duplicate email or username', async () => {
    const { t, avery, boardId } = await setup()
    try {
      const res = await addUser(t, avery.cookie, {
        displayName: 'Dana Pilot',
        email: 'Dana.Pilot@Example.com',
        username: 'dana',
        role: 'observer',
        boards: [{ boardId, role: 'member' }],
      })
      expect(res.status).toBe(201)
      expect(res.data.email).toBe('dana.pilot@example.com')
      expect(res.data.role).toBe('observer')
      expect(res.data.status).toBe('active')
      expect(res.data.boards).toEqual([expect.objectContaining({ boardId, role: 'member' })])
      const list = await api(t.app, avery.cookie, '/api/admin/users')
      expect(list.data.users.map((u: any) => u.username)).toContain('dana')
      expect(list.data.boards.length).toBeGreaterThanOrEqual(2)

      expect((await addUser(t, avery.cookie, { displayName: 'Dup', email: 'DANA.PILOT@example.com' })).status).toBe(409)
      expect((await addUser(t, avery.cookie, { displayName: 'Dup', email: 'other@example.com', username: 'dana' })).status).toBe(409)
      expect((await addUser(t, avery.cookie, { displayName: 'Bad', email: 'not-an-email' })).status).toBe(400)
      expect((await addUser(t, avery.cookie, { displayName: '', email: 'a@example.com' })).status).toBe(400)
      expect((await addUser(t, avery.cookie, { displayName: 'NoMail' })).status).toBe(400)
      expect((await addUser(t, avery.cookie, { displayName: 'Role', email: 'r@example.com', role: 'owner' })).status).toBe(400)
      // Tag defaults to @firstlast from the name when left blank.
      const auto = await addUser(t, avery.cookie, { displayName: 'Eli Auto', email: 'eli.auto@example.com' })
      expect(auto.status).toBe(201)
      expect(auto.data.username).toBe('eliauto')
    } finally {
      t.cleanup()
    }
  })

  it('changes email, name and username with validation, and the change shows across the app', async () => {
    const { t, avery, riley } = await setup()
    try {
      await addUser(t, avery.cookie, { displayName: 'Taken', email: 'taken@example.com', username: 'taken' })
      const ok = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { email: 'Riley@Example.test', displayName: 'Riley O.', username: 'riley.o' }))
      expect(ok.status).toBe(200)
      expect(ok.data).toMatchObject({ email: 'riley@example.test', displayName: 'Riley O.', username: 'riley.o' })
      const members = await api(t.app, riley.cookie, '/api/members')
      expect(members.data.members.find((m: any) => m.id === riley.id)).toMatchObject({ email: 'riley@example.test', username: 'riley.o' })
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { email: 'taken@example.com' }))).status).toBe(409)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { email: 'nope@' }))).status).toBe(400)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { username: 'taken' }))).status).toBe(409)
      expect((await api(t.app, avery.cookie, '/api/admin/users/mb_missing', send('PATCH', { email: 'x@example.com' }))).status).toBe(404)
    } finally {
      t.cleanup()
    }
  })

  it('changes workspace roles with effect right away, and guards the last admin and self-demotion', async () => {
    const { t, avery, riley } = await setup()
    try {
      // Self-demotion and self-suspension are refused.
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + avery.id, send('PATCH', { role: 'member' }))).status).toBe(409)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + avery.id, send('PATCH', { status: 'suspended' }))).status).toBe(409)
      // Promote Riley: Riley can use the console at once.
      const up = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { role: 'admin' }))
      expect(up.data.role).toBe('admin')
      expect((await api(t.app, riley.cookie, '/api/admin/users')).status).toBe(200)
      // Riley demotes Avery to observer; Avery loses access at once. Riley is now the last admin.
      expect((await api(t.app, riley.cookie, '/api/admin/users/' + avery.id, send('PATCH', { role: 'observer' }))).status).toBe(200)
      expect((await api(t.app, avery.cookie, '/api/admin/users')).status).toBe(403)
      // Observers are read-only: cannot create boards.
      expect((await api(t.app, avery.cookie, '/api/boards', json({ title: 'Nope' }))).status).toBe(403)
      // Last-admin guard via the workspace API too.
      const legacy = await api(t.app, riley.cookie, '/api/members/' + riley.id, send('PATCH', { role: 'member' }))
      expect(legacy.status).toBe(400)
    } finally {
      t.cleanup()
    }
  })

  it('adds, changes and removes per-board roles, enforcing observer read-only and the last board admin', async () => {
    const { t, avery, riley, boardId } = await setup()
    try {
      const base = '/api/admin/users/' + riley.id + '/boards/' + boardId
      // Riley cannot see the private board yet.
      expect((await api(t.app, riley.cookie, '/api/boards/' + boardId)).status).toBe(404)
      const add = await api(t.app, avery.cookie, base, send('PUT', { role: 'observer' }))
      expect(add.status).toBe(200)
      expect(add.data.boards).toEqual([expect.objectContaining({ boardId, role: 'observer' })])
      const snap = await api(t.app, riley.cookie, '/api/boards/' + boardId)
      expect(snap.status).toBe(200)
      expect(snap.data.board.canEdit).toBe(false)
      const listId = snap.data.lists[0].id
      expect((await api(t.app, riley.cookie, '/api/lists/' + listId + '/cards', json({ title: 'Should fail' }))).status).toBe(403)
      const upd = await api(t.app, avery.cookie, base, send('PUT', { role: 'member' }))
      expect(upd.data.boards[0].role).toBe('member')
      expect((await api(t.app, riley.cookie, '/api/boards/' + boardId)).data.board.canEdit).toBe(true)
      expect((await api(t.app, avery.cookie, base, send('PUT', { role: 'admin' }))).data.boards[0].role).toBe('admin')
      expect((await api(t.app, avery.cookie, base, send('PUT', { role: 'boss' }))).status).toBe(400)
      // Avery steps off as board admin; Riley is the only board admin and cannot be demoted or removed.
      const averyOff = await api(t.app, avery.cookie, '/api/admin/users/' + avery.id + '/boards/' + boardId, send('DELETE'))
      expect(averyOff.status).toBe(200)
      expect((await api(t.app, avery.cookie, base, send('PUT', { role: 'member' }))).status).toBe(409)
      expect((await api(t.app, avery.cookie, base, send('DELETE'))).status).toBe(409)
      // Put Avery back as board admin, then remove Riley.
      await api(t.app, avery.cookie, '/api/admin/users/' + avery.id + '/boards/' + boardId, send('PUT', { role: 'admin' }))
      const rm = await api(t.app, avery.cookie, base, send('DELETE'))
      expect(rm.status).toBe(200)
      expect(rm.data.boards).toEqual([])
      expect((await api(t.app, riley.cookie, '/api/boards/' + boardId)).status).toBe(404)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id + '/boards/bd_missing', send('PUT', { role: 'member' }))).status).toBe(404)
    } finally {
      t.cleanup()
    }
  })

  it('suspends and reactivates a user; suspended people cannot act or be picked', async () => {
    const { t, avery, riley } = await setup()
    try {
      expect((await api(t.app, riley.cookie, '/api/boards')).status).toBe(200)
      const s = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { status: 'suspended' }))
      expect(s.data.status).toBe('suspended')
      expect((await api(t.app, riley.cookie, '/api/boards')).status).toBe(401)
      const fresh = await login(t.app, t.password)
      expect((await api(t.app, fresh, '/api/session/identity', json({ memberId: riley.id }))).status).toBe(400)
      const session = await api(t.app, avery.cookie, '/api/session')
      expect(session.data.members.map((m: any) => m.id)).not.toContain(riley.id)
      const back = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { status: 'active' }))
      expect(back.data.status).toBe('active')
      expect((await api(t.app, fresh, '/api/session/identity', json({ memberId: riley.id }))).status).toBe(200)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('PATCH', { status: 'gone' }))).status).toBe(400)
    } finally {
      t.cleanup()
    }
  })

  it('deletes a user without breaking cards, comments or activity, with self and last-admin guards', async () => {
    const { t, avery, riley, boardId } = await setup()
    try {
      await api(t.app, avery.cookie, '/api/admin/users/' + riley.id + '/boards/' + boardId, send('PUT', { role: 'admin' }))
      const snap = await api(t.app, riley.cookie, '/api/boards/' + boardId)
      const listId = snap.data.lists[0].id
      const card = await api(t.app, riley.cookie, '/api/lists/' + listId + '/cards', json({ title: 'Riley card' }))
      expect(card.status).toBe(201)
      const cardId = card.data.cards[0].id
      expect((await api(t.app, riley.cookie, '/api/cards/' + cardId + '/members', json({ memberId: riley.id }))).status).toBeLessThan(300)
      const comment = await api(t.app, riley.cookie, '/api/cards/' + cardId + '/comments', json({ body: 'Riley was here' }))
      expect(comment.status).toBeLessThan(300)
      // Avery leaves the board so Riley is its only board admin.
      await api(t.app, avery.cookie, '/api/admin/users/' + avery.id + '/boards/' + boardId, send('DELETE'))

      // Guards: self-delete, wrong confirmation.
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + avery.id, send('DELETE', { confirmUsername: 'avery' }))).status).toBe(409)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('DELETE', { confirmUsername: 'wrong' }))).status).toBe(400)
      expect((await api(t.app, riley.cookie, '/api/admin/users/' + avery.id, send('DELETE', { confirmUsername: 'avery' }))).status).toBe(403)

      const del = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('DELETE', { confirmUsername: 'riley' }))
      expect(del.status).toBe(200)
      expect(del.data).toMatchObject({ boardsRemoved: 1, cardsUnassigned: 1, commentsKept: 1, boardAdminHandedOver: ['Ops board'] })
      expect(t.ctx.db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(t.ctx.db.get('SELECT id FROM members WHERE id = ?', [riley.id])).toBeUndefined()

      // The card and comment still load, with the comment signed by the old name.
      const detail = await api(t.app, avery.cookie, '/api/cards/' + cardId)
      expect(detail.status).toBe(200)
      expect(detail.data.memberIds ?? []).not.toContain(riley.id)
      expect(detail.data.comments).toHaveLength(1)
      expect(JSON.stringify(detail.data.comments[0])).toContain('Riley Okonkwo')
      const c = t.ctx.db.get<any>('SELECT member_id, author_name FROM comments WHERE card_id = ?', [cardId])
      expect(c).toMatchObject({ member_id: null, author_name: 'Riley Okonkwo' })
      const roles = await api(t.app, avery.cookie, '/api/boards/' + boardId)
      expect(roles.data.members).toEqual([expect.objectContaining({ memberId: avery.id, role: 'admin' })])
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('DELETE', { confirmUsername: 'riley' }))).status).toBe(404)

      // A suspended admin does not count as an active admin, and can be deleted.
      const zed = await addUser(t, avery.cookie, { displayName: 'Zed Admin', email: 'zed@example.com', username: 'zed', role: 'admin' })
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + zed.data.id, send('PATCH', { status: 'suspended' }))).status).toBe(200)
      expect((await api(t.app, avery.cookie, '/api/admin/users/' + zed.data.id, send('DELETE', { confirmUsername: 'zed' }))).status).toBe(200)
      expect(t.ctx.db.all('PRAGMA foreign_key_check')).toEqual([])
    } finally {
      t.cleanup()
    }
  })

  it('keeps at least one active workspace admin', async () => {
    const { t, avery } = await setup()
    try {
      const b = await addUser(t, avery.cookie, { displayName: 'Bea Admin', email: 'bea@example.com', username: 'bea', role: 'admin' })
      const bea = await login(t.app, t.password)
      await api(t.app, bea, '/api/session/identity', json({ memberId: b.data.id }))
      // Bea suspends Avery, so Bea is now the only active admin.
      expect((await api(t.app, bea, '/api/admin/users/' + avery.id, send('PATCH', { status: 'suspended' }))).status).toBe(200)
      expect((await api(t.app, bea, '/api/admin/users')).data.users.filter((u: any) => u.role === 'admin' && u.status === 'active').length).toBe(1)
      // Bea cannot demote, suspend or delete herself, which would leave no active admin.
      expect((await api(t.app, bea, '/api/admin/users/' + b.data.id, send('PATCH', { role: 'member' }))).status).toBe(409)
      expect((await api(t.app, bea, '/api/admin/users/' + b.data.id, send('PATCH', { status: 'suspended' }))).status).toBe(409)
      expect((await api(t.app, bea, '/api/admin/users/' + b.data.id, send('DELETE', { confirmUsername: 'bea' }))).status).toBe(409)
      // The service-level guard holds even if called with another admin as actor.
      const { adminUpdateUser, adminDeleteUser } = await import('../src/server/services/admin')
      const ghost = { member: { ...t.ctx.db.get<any>('SELECT * FROM members WHERE id = ?', [avery.id]), role: 'admin', status: 'active', deactivated_at: null }, clientId: null }
      expect(() => adminUpdateUser(t.ctx, ghost as any, b.data.id, { role: 'member' })).toThrow(/at least one active workspace admin/)
      expect(() => adminDeleteUser(t.ctx, ghost as any, b.data.id, 'bea')).toThrow(/at least one active workspace admin/)
    } finally {
      t.cleanup()
    }
  })

  it('records every change in the admin audit log', async () => {
    const { t, avery, boardId } = await setup()
    try {
      const u = await addUser(t, avery.cookie, { displayName: 'Audit Me', email: 'audit@example.com', username: 'auditme' })
      const id = u.data.id
      await api(t.app, avery.cookie, '/api/admin/users/' + id, send('PATCH', { email: 'audit2@example.com' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id, send('PATCH', { role: 'observer' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id + '/boards/' + boardId, send('PUT', { role: 'member' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id + '/boards/' + boardId, send('PUT', { role: 'observer' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id + '/boards/' + boardId, send('DELETE'))
      await api(t.app, avery.cookie, '/api/admin/users/' + id, send('PATCH', { status: 'suspended' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id, send('PATCH', { status: 'active' }))
      await api(t.app, avery.cookie, '/api/admin/users/' + id, send('DELETE', { confirmUsername: 'auditme' }))
      const log = await api(t.app, avery.cookie, '/api/admin/audit')
      expect(log.status).toBe(200)
      expect(log.data.entries.map((e: any) => e.action)).toEqual([
        'user.delete',
        'user.reactivate',
        'user.suspend',
        'board.remove',
        'board.role',
        'board.add',
        'user.role',
        'user.email',
        'user.create',
      ])
      expect(log.data.entries.every((e: any) => e.actorName === 'Avery Chen' && e.targetId === id)).toBe(true)
      expect(log.data.entries[7].summary).toContain('audit@example.com → audit2@example.com')
    } finally {
      t.cleanup()
    }
  })

  it('deletes Quinn, Riley and Sam one after another, whatever they own, and keeps the history', async () => {
    const { t, avery, boardId, otherBoardId } = await setup()
    try {
      const people: { id: string; username: string; name: string; cookie: string }[] = []
      for (const [name, username] of [['Quinn Alvarez', 'quinn'], ['Riley Okonkwo', 'riley2'], ['Sam Patel', 'sam']]) {
        const m = await join(t, name, username)
        people.push({ ...m, username, name })
      }
      const snap = await api(t.app, avery.cookie, '/api/boards/' + boardId)
      const listId = snap.data.lists[0].id
      const db = t.ctx.db
      const now = new Date().toISOString()
      for (const p of people) {
        await api(t.app, avery.cookie, '/api/admin/users/' + p.id + '/boards/' + boardId, send('PUT', { role: 'admin' }))
        await api(t.app, avery.cookie, '/api/admin/users/' + p.id + '/boards/' + otherBoardId, send('PUT', { role: 'member' }))
        const card = await api(t.app, p.cookie, '/api/lists/' + listId + '/cards', json({ title: p.name + ' card' }))
        expect(card.status).toBe(201)
        const cardId = card.data.cards[0].id as string
        await api(t.app, p.cookie, '/api/cards/' + cardId + '/members', json({ memberId: p.id }))
        expect((await api(t.app, p.cookie, '/api/cards/' + cardId + '/comments', json({ body: p.name + ' says hi' }))).status).toBeLessThan(300)
        // Everything else that can point at a person: stars, notifications, templates, links, Jira links, checklist items, attachments, boards.
        db.run('INSERT INTO board_stars (board_id, member_id, created_at) VALUES (?, ?, ?)', [boardId, p.id, now])
        db.run("INSERT INTO notifications (id, member_id, type, actor_id, data, created_at) VALUES (?, ?, 'mention', ?, '{}', ?)", ['nt_' + p.username, p.id, p.id, now])
        db.run("INSERT INTO notifications (id, member_id, type, actor_id, data, created_at) VALUES (?, ?, 'mention', ?, '{}', ?)", ['nu_' + p.username, avery.id, p.id, now])
        db.run('INSERT INTO card_templates (id, board_id, title, created_by, created_at) VALUES (?, ?, ?, ?, ?)', ['tp_' + p.username, boardId, 'T', p.id, now])
        db.run('INSERT INTO jira_links (id, card_id, issue_key, created_by, created_at) VALUES (?, ?, ?, ?, ?)', ['jl_' + p.username, cardId, 'ROB-' + p.id.length, p.id, now])
        db.run("INSERT INTO attachments (id, card_id, kind, name, url, created_by, created_at) VALUES (?, ?, 'link', 'L', 'https://example.com', ?, ?)", ['at_' + p.username, cardId, p.id, now])
        db.run('INSERT INTO checklists (id, card_id, title, position, created_at) VALUES (?, ?, ?, 1, ?)', ['cl_' + p.username, cardId, 'C', now])
        db.run('INSERT INTO check_items (id, checklist_id, text, checked, position, checked_by, created_at) VALUES (?, ?, ?, 1, 1, ?, ?)', ['ci_' + p.username, 'cl_' + p.username, 'item', p.id, now])
        db.run('UPDATE boards SET created_by = ? WHERE id = ?', [p.id, otherBoardId])
        db.run('UPDATE cards SET created_by = ? WHERE id = ?', [p.id, cardId])
      }
      // A person who still has a live session, as Riley and Sam do while they are signed in.
      expect(db.get<any>('SELECT COUNT(*) c FROM sessions WHERE member_id = ?', [people[1].id]).c).toBeGreaterThan(0)

      for (const [i, p] of people.entries()) {
        // The dialog shows "@username"; typing it that way is accepted too.
        const confirm = i === 1 ? '@' + p.username.toUpperCase() : p.username
        const del = await api(t.app, avery.cookie, '/api/admin/users/' + p.id, send('DELETE', { confirmUsername: confirm }))
        expect(del.status, JSON.stringify(del.data)).toBe(200)
        expect(del.data).toMatchObject({ boardsRemoved: 2, cardsUnassigned: 1, commentsKept: 1 })
        expect(db.all('PRAGMA foreign_key_check')).toEqual([])
        expect(db.get('SELECT id FROM members WHERE id = ?', [p.id])).toBeUndefined()
        // Deleting again is a clean 404, never a 500.
        expect((await api(t.app, avery.cookie, '/api/admin/users/' + p.id, send('DELETE', { confirmUsername: p.username }))).status).toBe(404)
        const users = (await api(t.app, avery.cookie, '/api/admin/users')).data.users.map((u: any) => u.username)
        expect(users).not.toContain(p.username)
        expect(users).toContain('avery')
      }
      // History survives, signed with the old names, and the boards still load.
      const authors = db.all<any>('SELECT author_name FROM comments WHERE author_name IS NOT NULL ORDER BY author_name').map((r) => r.author_name)
      expect(authors).toEqual(['Quinn Alvarez', 'Riley Okonkwo', 'Sam Patel'])
      expect((await api(t.app, avery.cookie, '/api/boards/' + boardId)).status).toBe(200)
      expect((await api(t.app, avery.cookie, '/api/boards/' + otherBoardId)).status).toBe(200)
      expect(db.all('SELECT * FROM admin_audit_log WHERE action = ?', ['user.delete'])).toHaveLength(3)
    } finally {
      t.cleanup()
    }
  })

  it('still deletes a person when a table added later points at members(id)', async () => {
    const { t, avery, riley } = await setup()
    try {
      const db = t.ctx.db
      db.exec('CREATE TABLE future_required (id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id))')
      db.exec('CREATE TABLE future_optional (id TEXT PRIMARY KEY, owner_id TEXT REFERENCES members(id))')
      db.run('INSERT INTO future_required (id, member_id) VALUES (?, ?)', ['a', riley.id])
      db.run('INSERT INTO future_optional (id, owner_id) VALUES (?, ?)', ['b', riley.id])
      const del = await api(t.app, avery.cookie, '/api/admin/users/' + riley.id, send('DELETE', { confirmUsername: 'riley' }))
      expect(del.status, JSON.stringify(del.data)).toBe(200)
      expect(db.all('SELECT * FROM future_required')).toEqual([])
      expect(db.get<any>('SELECT owner_id FROM future_optional WHERE id = ?', ['b']).owner_id).toBeNull()
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    } finally {
      t.cleanup()
    }
  })
})
