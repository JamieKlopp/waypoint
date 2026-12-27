import { afterEach, describe, expect, it } from 'vitest'
import { makeApp, json, login, asUser, api } from './helpers'
import {
  apiUrl,
  assetUrl,
  eventsUrl,
  isNativeApp,
  normalizeServerUrl,
  setNativeAppForTests,
  setServerUrl,
  setSessionToken,
  wsUrl,
  ServerUrlError,
} from '../src/client/serverUrl'
import { isAllowedCorsOrigin, NATIVE_APP_ORIGINS } from '../src/server/http/cors'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
  setNativeAppForTests(null)
})

describe('mobile bearer session auth', () => {
  it('returns a session token only when the client asks for one', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    const web = await t.app.request('/login', json({ password: t.password }))
    expect(web.status).toBe(200)
    expect(await web.json()).not.toHaveProperty('token')
    expect(web.headers.get('set-cookie')).toContain('waypoint_session=')

    const mobile = await t.app.request('/login', json({ password: t.password }, { 'x-waypoint-auth': 'bearer' }))
    expect(mobile.status).toBe(200)
    const body = (await mobile.json()) as { token?: string }
    expect(typeof body.token).toBe('string')
    // The cookie is still written, so web behavior is unchanged.
    expect(mobile.headers.get('set-cookie')).toContain('waypoint_session=')

    const alias = await t.app.request('/api/auth/login', json({ password: t.password, tokenResponse: true }))
    expect(alias.status).toBe(200)
    expect(typeof ((await alias.json()) as { token?: string }).token).toBe('string')
  })

  it('accepts Authorization: Bearer in place of the session cookie', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    const res = await t.app.request('/login', json({ password: t.password }, { 'x-waypoint-auth': 'bearer' }))
    const { token } = (await res.json()) as { token: string }
    const bearer = { authorization: 'Bearer ' + token }

    const anon = await t.app.request('/api/boards')
    expect(anon.status).toBe(401)

    // Signed in, but no person chosen yet: the gate passes and asks for an identity.
    const boards = await t.app.request('/api/boards', { headers: bearer })
    expect(boards.status).toBe(401)
    expect(((await boards.json()) as { error: string }).error).toBe('identity_required')

    const who = await t.app.request('/api/session/identity', json({ displayName: 'Mobile Person', username: 'mobile.person' }, bearer))
    expect([200, 201]).toContain(who.status)
    const session = await t.app.request('/api/session', { headers: bearer })
    expect(session.status).toBe(200)
    expect(((await session.json()) as { me: { username: string } }).me.username).toBe('mobile.person')

    const bad = await t.app.request('/api/session', { headers: { authorization: 'Bearer ' + 'x'.repeat(43) } })
    expect(bad.status).toBe(401)

    const out = await t.app.request('/logout', { method: 'POST', headers: bearer })
    expect(out.status).toBe(200)
    const after = await t.app.request('/api/session', { headers: bearer })
    expect(after.status).toBe(401)
  })

  it('keeps cookie sessions working exactly as before', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    const cookie = await asUser(t.app, t.password, 'Web Person', 'web.person')
    const session = await api(t.app, cookie, '/api/session')
    expect(session.status).toBe(200)
    expect(session.data.me.username).toBe('web.person')
    const plain = await login(t.app, t.password)
    expect(plain.startsWith('waypoint_session=')).toBe(true)
  })

  it('accepts ?access_token= on GET file, background, and event-stream URLs only', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    const res = await t.app.request('/login', json({ password: t.password }, { 'x-waypoint-auth': 'bearer' }))
    const { token } = (await res.json()) as { token: string }

    const avatar = await t.app.request('/files/avatars/nobody?access_token=' + encodeURIComponent(token))
    expect(((await avatar.json()) as { error: string }).error).not.toBe('unauthenticated')

    const noToken = await t.app.request('/files/avatars/nobody')
    expect(noToken.status).toBe(401)
    expect(((await noToken.json()) as { error: string }).error).toBe('unauthenticated')

    // Not honored on ordinary API routes, and not on writes.
    const boards = await t.app.request('/api/boards?access_token=' + encodeURIComponent(token))
    expect(boards.status).toBe(401)
  })

  it('reports itself on /healthz so the apps can validate a server address', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    const res = await t.app.request('/healthz')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; app: string }
    expect(body.ok).toBe(true)
    expect(body.app).toBe('woodstack')
  })
})

describe('CORS for native app origins', () => {
  it('answers preflight and adds CORS headers for Capacitor origins', async () => {
    const t = makeApp()
    cleanup = t.cleanup
    for (const origin of NATIVE_APP_ORIGINS) {
      const pre = await t.app.request('/api/boards', {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
      })
      expect(pre.status, origin).toBe(204)
      expect(pre.headers.get('access-control-allow-origin'), origin).toBe(origin)
      expect(pre.headers.get('access-control-allow-headers')).toContain('authorization')
      expect(pre.headers.get('access-control-allow-credentials')).toBeNull()
    }
    const health = await t.app.request('/healthz', { headers: { origin: 'capacitor://localhost' } })
    expect(health.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
  })

  it('does not add CORS headers for other websites, and allows configured extra origins', async () => {
    const t = makeApp({ WAYPOINT_CORS_ORIGINS: 'https://boards.example.org' })
    cleanup = t.cleanup
    const evil = await t.app.request('/healthz', { headers: { origin: 'https://evil.example' } })
    expect(evil.headers.get('access-control-allow-origin')).toBeNull()
    const extra = await t.app.request('/healthz', { headers: { origin: 'https://boards.example.org' } })
    expect(extra.headers.get('access-control-allow-origin')).toBe('https://boards.example.org')
    const plain = await t.app.request('/healthz')
    expect(plain.headers.get('access-control-allow-origin')).toBeNull()
    expect(isAllowedCorsOrigin('https://evil.example', { corsOrigins: [] })).toBe(false)
  })
})

describe('client server URL helpers', () => {
  it('normalizes typed server addresses', () => {
    expect(normalizeServerUrl('boards.example.com')).toBe('https://boards.example.com')
    expect(normalizeServerUrl(' https://boards.example.com/ ')).toBe('https://boards.example.com')
    expect(normalizeServerUrl('http://10.0.0.5:3000/waypoint/')).toBe('http://10.0.0.5:3000/waypoint')
    expect(normalizeServerUrl('localhost:3000')).toBe('https://localhost:3000')
    expect(normalizeServerUrl('https://boards.example.com/?a=1#x')).toBe('https://boards.example.com')
    expect(() => normalizeServerUrl('')).toThrow(ServerUrlError)
    expect(() => normalizeServerUrl('ftp://boards.example.com')).toThrow(ServerUrlError)
    expect(() => normalizeServerUrl('javascript:alert(1)')).toThrow(ServerUrlError)
    expect(() => normalizeServerUrl('https://user:pw@boards.example.com')).toThrow(ServerUrlError)
  })

  it('uses relative URLs on the web and the configured server in native apps', async () => {
    setNativeAppForTests(false)
    expect(isNativeApp()).toBe(false)
    expect(apiUrl('api/boards')).toBe('/api/boards')
    expect(assetUrl('/files/abc/pic.png', '/files/abc/pic.png')).toBe('/files/abc/pic.png')
    expect(eventsUrl()).toBe('/api/events')

    setNativeAppForTests(true)
    await setServerUrl('https://boards.example.com/waypoint/')
    await setSessionToken('tok_abcdefghijklmnopqrstuvwxyz')
    expect(apiUrl('api/boards')).toBe('https://boards.example.com/waypoint/api/boards')
    expect(apiUrl('/login')).toBe('https://boards.example.com/waypoint/login')
    expect(assetUrl('files/abc/pic.png', '/files/abc/pic.png')).toBe(
      'https://boards.example.com/waypoint/files/abc/pic.png?access_token=tok_abcdefghijklmnopqrstuvwxyz',
    )
    expect(assetUrl('branding/logo.svg', '/branding/logo.svg')).toBe('https://boards.example.com/waypoint/branding/logo.svg')
    expect(assetUrl('https://cdn.example.com/x.png', 'https://cdn.example.com/x.png')).toBe('https://cdn.example.com/x.png')
    expect(eventsUrl()).toBe('https://boards.example.com/waypoint/api/events?access_token=tok_abcdefghijklmnopqrstuvwxyz')
    expect(wsUrl('api/events')).toBe('wss://boards.example.com/waypoint/api/events')
  })
})
