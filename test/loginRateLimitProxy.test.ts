import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/server/config'
import { json, makeApp } from './helpers'

// Behind a reverse proxy every request arrives from the proxy's socket address.
const proxySocket = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } } }

async function failLogin(app: ReturnType<typeof makeApp>['app'], headers: Record<string, string> = {}) {
  const res = await app.request('/login', json({ password: 'wrong password' }, headers), proxySocket)
  return res.status
}

async function exhaust(app: ReturnType<typeof makeApp>['app'], headers: Record<string, string>, attempts: number) {
  const statuses: number[] = []
  for (let i = 0; i < attempts; i++) statuses.push(await failLogin(app, headers))
  return statuses
}

describe('login rate limiter and TRUST_PROXY', () => {
  it('reads plain TRUST_PROXY and the WOODSTACK_/WAYPOINT_ variants', () => {
    expect(loadConfig({}).trustProxy).toBe(false)
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true)
    expect(loadConfig({ TRUST_PROXY: '1' }).trustProxy).toBe(true)
    expect(loadConfig({ TRUST_PROXY: 'false' }).trustProxy).toBe(false)
    expect(loadConfig({ WOODSTACK_TRUST_PROXY: 'true' }).trustProxy).toBe(true)
    expect(loadConfig({ WAYPOINT_TRUST_PROXY: 'true' }).trustProxy).toBe(true)
    expect(loadConfig({ WOODSTACK_TRUST_PROXY: 'false', TRUST_PROXY: 'true' }).trustProxy).toBe(false)
  })

  it('with TRUST_PROXY=true, distinct X-Real-IP clients behind the proxy get independent buckets', async () => {
    const t = makeApp({ TRUST_PROXY: 'true' }, { loginRateLimit: { attempts: 3, windowMinutes: 15 } })
    try {
      expect(await exhaust(t.app, { 'x-real-ip': '203.0.113.10' }, 3)).toEqual([401, 401, 401])
      expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.10' })).toBe(429)
      // A different client behind the same proxy is not locked out.
      expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.20' })).toBe(401)
      expect(await failLogin(t.app, { 'x-real-ip': '2001:db8::20' })).toBe(401)
    } finally {
      t.cleanup()
    }
  })

  it('with WOODSTACK_TRUST_PROXY=true, distinct leftmost X-Forwarded-For clients get independent buckets', async () => {
    const t = makeApp({ WOODSTACK_TRUST_PROXY: 'true' }, { loginRateLimit: { attempts: 3, windowMinutes: 15 } })
    try {
      expect(await exhaust(t.app, { 'x-forwarded-for': '198.51.100.7, 10.0.0.2' }, 3)).toEqual([401, 401, 401])
      // Same original client, different proxy chain: still the same bucket.
      expect(await failLogin(t.app, { 'x-forwarded-for': '198.51.100.7, 10.0.0.9' })).toBe(429)
      expect(await failLogin(t.app, { 'x-forwarded-for': '198.51.100.8, 10.0.0.2' })).toBe(401)
    } finally {
      t.cleanup()
    }
  })

  it('with TRUST_PROXY=true, X-Real-IP wins over X-Forwarded-For', async () => {
    const t = makeApp({ TRUST_PROXY: 'true' }, { loginRateLimit: { attempts: 2, windowMinutes: 15 } })
    try {
      await exhaust(t.app, { 'x-real-ip': '203.0.113.30', 'x-forwarded-for': '192.0.2.1' }, 2)
      expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.30', 'x-forwarded-for': '192.0.2.99' })).toBe(429)
      expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.31', 'x-forwarded-for': '192.0.2.1' })).toBe(401)
    } finally {
      t.cleanup()
    }
  })

  for (const env of [{}, { TRUST_PROXY: 'false' }] as NodeJS.ProcessEnv[]) {
    const label = env.TRUST_PROXY ? 'TRUST_PROXY=false' : 'TRUST_PROXY unset'
    it('with ' + label + ', spoofed X-Real-IP / X-Forwarded-For headers do not bypass the limiter', async () => {
      const t = makeApp(env, { loginRateLimit: { attempts: 3, windowMinutes: 15 } })
      try {
        expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.1' })).toBe(401)
        expect(await failLogin(t.app, { 'x-forwarded-for': '203.0.113.2' })).toBe(401)
        expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.3', 'x-forwarded-for': '203.0.113.4' })).toBe(401)
        // Rotating spoofed headers does not reset the bucket: it is keyed on the socket address.
        expect(await failLogin(t.app, { 'x-real-ip': '203.0.113.5' })).toBe(429)
        expect(await failLogin(t.app, { 'x-forwarded-for': '203.0.113.6, 203.0.113.7' })).toBe(429)
        expect(await failLogin(t.app)).toBe(429)
      } finally {
        t.cleanup()
      }
    })
  }
})
