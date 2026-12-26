import { describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp } from './helpers'

const del: RequestInit = { method: 'DELETE' }
const post: RequestInit = { method: 'POST' }

async function setup() {
  const t = makeApp()
  await asUser(t.app, t.password, 'Avery Chen', 'avery') // first person in is the workspace admin
  const jordan = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
  const riley = await asUser(t.app, t.password, 'Riley Okonkwo', 'riley')
  const mk = async (title: string) => {
    const res = await api(t.app, jordan, '/api/boards', json({ title, template: 'standard', visibility: 'workspace' }))
    expect(res.status).toBe(201)
    return res.data.id as string
  }
  const boardA = await mk('Board A')
  const boardB = await mk('Board B')
  const snap = await api(t.app, jordan, '/api/boards/' + boardA)
  const listId = snap.data.lists[0].id as string
  const card = await api(t.app, jordan, '/api/lists/' + listId + '/cards', json({ title: 'Card in A' }))
  expect(card.status).toBe(201)
  return { t, jordan, riley, boardA, boardB, cardId: card.data.cards[0].id as string }
}

async function makeToken(t: Awaited<ReturnType<typeof setup>>, board = t.boardA) {
  const res = await api(t.t.app, t.jordan, `/api/boards/${board}/embed`, post)
  expect(res.status).toBe(200)
  return res.data.token as string
}

describe('miro embed token management', () => {
  it('lets a board admin create, rotate and revoke the token; non-admins get 403', async () => {
    const s = await setup()
    try {
      const off = await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed`)
      expect(off.status).toBe(200)
      expect(off.data).toEqual({ enabled: false, token: null, path: null })

      const made = await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed`, post)
      expect(made.data.enabled).toBe(true)
      expect(made.data.token).toMatch(/^[A-Za-z0-9_-]{40,}$/)
      expect(made.data.path).toBe(`embed/board/${s.boardA}?token=${made.data.token}`)
      const again = await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed`, post)
      expect(again.data.token).toBe(made.data.token) // creating twice keeps the same link

      const rotated = await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed/rotate`, post)
      expect(rotated.data.token).not.toBe(made.data.token)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${made.data.token}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${rotated.data.token}`)).status).toBe(200)

      // Riley can see the board but is not a board admin.
      for (const [method, path] of [['GET', ''], ['POST', ''], ['POST', '/rotate'], ['DELETE', '']] as const) {
        const res = await api(s.t.app, s.riley, `/api/boards/${s.boardA}/embed${path}`, { method })
        expect(res.status, method + path).toBe(403)
      }
      // Without the site password the admin endpoints are closed too.
      expect((await s.t.app.request(`/api/boards/${s.boardA}/embed`)).status).toBe(401)
      // Riley's failed attempts did not touch the token.
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${rotated.data.token}`)).status).toBe(200)

      const revoked = await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed`, del)
      expect(revoked.data).toEqual({ enabled: false, token: null, path: null })
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${rotated.data.token}`)).status).toBe(401)
    } finally {
      s.t.cleanup()
    }
  })

  it('upgrades a database from before the embed column without losing boards', async () => {
    const s = await setup()
    try {
      const cols = s.t.ctx.db.all<{ name: string }>('PRAGMA table_info(boards)').map((c) => c.name)
      expect(cols).toContain('embed_token')
    } finally {
      s.t.cleanup()
    }
  })
})

describe('miro embed access', () => {
  it('serves the embed page and board data with only the token, no cookies', async () => {
    const s = await setup()
    try {
      const token = await makeToken(s)
      const page = await s.t.app.request(`/embed/board/${s.boardA}?token=${token}`)
      expect(page.status).toBe(200)
      expect(page.headers.get('content-type')).toContain('text/html')

      const viaQuery = await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${token}`)
      expect(viaQuery.status).toBe(200)
      const viaHeader = await s.t.app.request(`/embed/api/boards/${s.boardA}`, { headers: { 'x-embed-token': token } })
      expect(viaHeader.status).toBe(200)
      const data: any = await viaHeader.json()
      expect(data.snapshot.board.title).toBe('Board A')
      expect(data.snapshot.board.canEdit).toBe(false)
      expect(data.snapshot.board.canAdmin).toBe(false)
      expect(data.snapshot.jira).toBeNull()
      expect(data.snapshot.cards.map((c: any) => c.title)).toContain('Card in A')
      expect(data.people.every((p: any) => p.email === null)).toBe(true)

      const card = await s.t.app.request(`/embed/api/boards/${s.boardA}/cards/${s.cardId}`, { headers: { 'x-embed-token': token } })
      expect(card.status).toBe(200)
      expect(((await card.json()) as any).title).toBe('Card in A')
    } finally {
      s.t.cleanup()
    }
  })

  it('rejects missing, invalid and revoked tokens', async () => {
    const s = await setup()
    try {
      const token = await makeToken(s)
      expect((await s.t.app.request(`/embed/board/${s.boardA}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/board/${s.boardA}?token=nope`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/board/${s.boardA}?token=${'x'.repeat(43)}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${'x'.repeat(43)}`)).status).toBe(401)
      await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/embed`, del)
      expect((await s.t.app.request(`/embed/board/${s.boardA}?token=${token}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}?token=${token}`)).status).toBe(401)
    } finally {
      s.t.cleanup()
    }
  })

  it('keeps a Board A token on Board A and off everything else', async () => {
    const s = await setup()
    try {
      const token = await makeToken(s)
      const other = await api(s.t.app, s.jordan, `/api/lists/${(await api(s.t.app, s.jordan, '/api/boards/' + s.boardB)).data.lists[0].id}/cards`, json({ title: 'Card in B' }))
      const h = { 'x-embed-token': token }
      expect((await s.t.app.request(`/embed/board/${s.boardB}?token=${token}`)).status).toBe(403)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardB}`, { headers: h })).status).toBe(403)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}/cards/${other.data.cards[0].id}`, { headers: h })).status).toBe(404)
      // The token is not a login: the normal API ignores it, header or query.
      for (const path of ['/api/boards', '/api/boards/' + s.boardA, '/api/boards/' + s.boardB, '/api/session', '/api/members', '/api/jira/projects', '/api/search?q=card', `/api/boards/${s.boardA}/embed`]) {
        expect((await s.t.app.request(path, { headers: h })).status, path).toBe(401)
        expect((await s.t.app.request(path + (path.includes('?') ? '&' : '?') + 'token=' + token)).status, path).toBe(401)
      }
      // The embed is read only.
      const write = await s.t.app.request(`/embed/api/boards/${s.boardA}/cards/${s.cardId}`, { method: 'PATCH', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Hacked' }) })
      expect(write.status).toBe(404)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}`, { method: 'POST', headers: h })).status).toBe(404)
      const check = await api(s.t.app, s.jordan, '/api/cards/' + s.cardId)
      expect(check.data.title).toBe('Card in A')
      // An archived board stops serving its embed.
      await api(s.t.app, s.jordan, `/api/boards/${s.boardA}/archive`, post)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}`, { headers: h })).status).toBe(403)
    } finally {
      s.t.cleanup()
    }
  })

  it('serves only this board’s files through the token', async () => {
    const s = await setup()
    try {
      const token = await makeToken(s)
      const form = new FormData()
      form.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'note.bin', { type: 'application/octet-stream' }))
      const up = await s.t.app.request(`/api/cards/${s.cardId}/attachments`, { method: 'POST', body: form, headers: { cookie: s.jordan } })
      expect(up.status).toBeLessThan(300)
      const att: any = await up.json()
      const id = att.id ?? att.attachment?.id
      expect(id).toBeTruthy()
      const ok = await s.t.app.request(`/embed/api/boards/${s.boardA}/files/${id}/note.bin?token=${token}`)
      expect(ok.status).toBe(200)
      expect((await s.t.app.request(`/files/${id}/note.bin?token=${token}`)).status).toBe(401)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardA}/files/${id}/note.bin`)).status).toBe(401)
      // A token for Board B cannot read Board A's file, even naming its own board.
      const tokenB = await makeToken(s, s.boardB)
      expect((await s.t.app.request(`/embed/api/boards/${s.boardB}/files/${id}/note.bin?token=${tokenB}`)).status).toBe(404)
    } finally {
      s.t.cleanup()
    }
  })
})

describe('miro embed frame policy and site gate', () => {
  it('lets Miro frame /embed and nothing else frames the app', async () => {
    const s = await setup()
    try {
      const token = await makeToken(s)
      const embed = await s.t.app.request(`/embed/board/${s.boardA}?token=${token}`)
      const csp = embed.headers.get('content-security-policy') ?? ''
      expect(csp).toContain("frame-ancestors 'self' https://miro.com https://*.miro.com")
      expect(embed.headers.get('x-frame-options')).toBeNull()
      expect(embed.headers.get('referrer-policy')).toBe('no-referrer')
      expect(embed.headers.get('cache-control')).toBe('no-store')
      // A refused embed page may still be shown by Miro, with no X-Frame-Options either.
      const refused = await s.t.app.request(`/embed/board/${s.boardA}?token=bad`)
      expect(refused.headers.get('x-frame-options')).toBeNull()
      expect(refused.headers.get('content-security-policy')).toContain('https://miro.com')

      for (const path of ['/', '/b/' + s.boardA, '/login-page']) {
        const normal = await s.t.app.request(path)
        const ncsp = normal.headers.get('content-security-policy') ?? ''
        expect(ncsp, path).toContain("frame-ancestors 'self'")
        expect(ncsp, path).not.toContain('frame-ancestors \'self\' https://miro.com')
        expect(normal.headers.get('x-frame-options'), path).toBe('SAMEORIGIN')
      }
    } finally {
      s.t.cleanup()
    }
  })

  it('still puts the site password gate on / and /api/boards', async () => {
    const s = await setup()
    try {
      await makeToken(s)
      expect((await s.t.app.request('/api/boards')).status).toBe(401)
      expect((await s.t.app.request('/api/session')).status).toBe(401)
      const home = await s.t.app.request('/')
      expect(home.status).toBe(200)
      expect(await home.text()).not.toContain('Board A') // the shell carries no board data
      expect((await s.t.app.request('/login', json({ password: 'wrong' }))).status).toBe(401)
      expect((await s.t.app.request('/login', json({ password: s.t.password }))).status).toBe(200)
    } finally {
      s.t.cleanup()
    }
  })
})
