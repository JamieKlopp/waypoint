import { describe, expect, it } from 'vitest'
import { api, asUser, json, login, makeApp } from './helpers'

// Signing in names the person together with the site password, so the browser goes straight
// to the boards and never shows the "Who is working?" picker.
async function signIn(app: ReturnType<typeof makeApp>['app'], body: Record<string, unknown>) {
  const res = await app.request('/login', json(body))
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? ''
  return { status: res.status, data: (await res.json()) as any, cookie }
}

describe('sign-in binds the person directly', () => {
  async function workspace() {
    const t = makeApp()
    const admin = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    await api(t.app, admin, '/api/members', json({ displayName: 'Moira Hill', username: 'moirahill1' }))
    await api(t.app, admin, '/api/members', json({ displayName: 'Marley Johnson', username: 'marleyjohnson3' }))
    const marley = (await api(t.app, admin, '/api/members')).data.members.find((m: any) => m.username === 'marleyjohnson3')
    await api(t.app, admin, '/api/members/' + marley.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'marley.johnson@example.com' }) })
    return t
  }

  it('lands on the named person in one round trip, by username, @username, name, first name, or email', async () => {
    const t = await workspace()
    try {
      for (const [user, expected] of [
        ['jordan.lee', 'jordan.lee'],
        ['@moirahill1', 'moirahill1'],
        ['Moira Hill', 'moirahill1'],
        ['marley', 'marleyjohnson3'],
        ['MARLEY.JOHNSON@example.com', 'marleyjohnson3'],
        ['marley.johnson', 'marleyjohnson3'],
        ['jordan.lee@example.com', 'jordan.lee'],
      ]) {
        const res = await signIn(t.app, { password: t.password, user })
        expect(res.status, user).toBe(200)
        expect(res.data.me.username, user).toBe(expected)
        const session = await api(t.app, res.cookie, '/api/session')
        expect(session.data.me.username, user).toBe(expected)
        // Boards open straight away: no identity_required, so no picker.
        expect((await api(t.app, res.cookie, '/api/boards')).status, user).toBe(200)
      }
    } finally {
      t.cleanup()
    }
  })

  it('defaults a blank name to the workspace admin', async () => {
    const t = await workspace()
    try {
      const res = await signIn(t.app, { password: t.password })
      expect(res.status).toBe(200)
      expect(res.data.me.username).toBe('jordan.lee')
      expect((await api(t.app, res.cookie, '/api/session')).data.me.role).toBe('admin')
    } finally {
      t.cleanup()
    }
  })

  it('keeps the password gate: wrong password reveals nothing, unknown name opens no session', async () => {
    const t = await workspace()
    try {
      const bad = await signIn(t.app, { password: 'nope', user: 'jordan.lee' })
      expect(bad.status).toBe(401)
      expect(bad.cookie).toBe('')
      expect(JSON.stringify(bad.data)).not.toContain('Moira')
      const unknown = await signIn(t.app, { password: t.password, user: 'nobody-here' })
      expect(unknown.status).toBe(401)
      expect(unknown.data.error).toBe('unknown_person')
      expect(unknown.cookie).toBe('')
      expect((await t.app.request('/api/members')).status).toBe(401)
    } finally {
      t.cleanup()
    }
  })

  it('never signs in as a suspended or deactivated person', async () => {
    const t = await workspace()
    try {
      const admin = await login(t.app, t.password)
      const moira = (await api(t.app, admin, '/api/members')).data.members.find((m: any) => m.username === 'moirahill1')
      await api(t.app, admin, '/api/members/' + moira.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deactivated: true }) })
      expect((await signIn(t.app, { password: t.password, user: 'moirahill1' })).status).toBe(401)
    } finally {
      t.cleanup()
    }
  })

  it('still lets someone switch person after signing in', async () => {
    const t = await workspace()
    try {
      const res = await signIn(t.app, { password: t.password, user: 'jordan.lee' })
      const moira = (await api(t.app, res.cookie, '/api/members')).data.members.find((m: any) => m.username === 'moirahill1')
      const switched = await api(t.app, res.cookie, '/api/session/identity', json({ memberId: moira.id }))
      expect(switched.status).toBe(200)
      expect(switched.data.me.username).toBe('moirahill1')
    } finally {
      t.cleanup()
    }
  })

  it('on a brand-new workspace with nobody yet, sign-in opens the session for creating the first person', async () => {
    const t = makeApp()
    try {
      const res = await signIn(t.app, { password: t.password })
      expect(res.status).toBe(200)
      expect(res.data.me).toBeNull()
    } finally {
      t.cleanup()
    }
  })
})
