import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeApp, json, type TestApp } from './helpers'
import { displayNameFromEmail, resolveSeedAdmin, seedSample } from '../src/server/services/seed'
import { createMember } from '../src/server/services/members'

let current: TestApp | null = null

afterEach(() => {
  current?.cleanup()
  current = null
  vi.unstubAllEnvs()
})

function setAdminEnv(vars: Record<string, string | undefined>) {
  for (const key of [
    'WOODSTACK_ADMIN_NAME',
    'WOODSTACK_ADMIN_EMAIL',
    'WOODSTACK_ADMIN_PASSWORD',
    'WAYPOINT_ADMIN_NAME',
    'WAYPOINT_ADMIN_EMAIL',
    'WAYPOINT_ADMIN_PASSWORD',
  ]) {
    vi.stubEnv(key, vars[key] ?? '')
  }
}

async function freshSeed(vars: Record<string, string | undefined> = {}): Promise<TestApp> {
  setAdminEnv(vars)
  current = makeApp()
  await seedSample(current.ctx)
  return current
}

function members(t: TestApp) {
  return t.ctx.db.all<{
    id: string
    username: string
    display_name: string
    initials: string
    email: string | null
    role: string
    password_hash: string | null
  }>('SELECT * FROM members WHERE workspace_id = ? ORDER BY created_at', [t.ctx.workspaceId])
}

async function post(t: TestApp, path: string, body: unknown) {
  const res = await t.app.request(path, json(body))
  return { status: res.status, data: await res.json().catch(() => null) as any }
}

describe('first-boot workspace admin seeding', () => {
  it('seeds the signup customer as admin from WOODSTACK_ADMIN_NAME + WOODSTACK_ADMIN_EMAIL', async () => {
    const t = await freshSeed({ WOODSTACK_ADMIN_NAME: '  Jamie Customer ', WOODSTACK_ADMIN_EMAIL: '  Jamie.Customer@Example.COM ' })
    const rows = members(t)
    const admin = rows.find((m) => m.role === 'admin')!
    expect(admin.display_name).toBe('Jamie Customer')
    expect(admin.email).toBe('jamie.customer@example.com')
    expect(admin.initials).toBe('JC')
    expect(rows.filter((m) => m.role === 'admin')).toHaveLength(1)
    expect(rows.some((m) => m.display_name === 'Avery Chen')).toBe(false)
    expect(rows.map((m) => m.username)).toEqual(expect.arrayContaining(['riley', 'sam', 'quinn']))

    // Demo boards and card assignments still point at the seeded admin.
    const boards = t.ctx.db.all<{ created_by: string }>('SELECT created_by FROM boards')
    expect(boards.length).toBeGreaterThan(0)
    for (const b of boards) expect(b.created_by).toBe(admin.id)
    const assigned = t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM card_members WHERE member_id = ?', [admin.id])!.n
    expect(assigned).toBeGreaterThan(0)
    expect(t.ctx.db.get<{ n: number }>('PRAGMA foreign_keys')!.n ?? 1).toBe(1)
    expect(t.ctx.db.all('PRAGMA foreign_key_check')).toHaveLength(0)
  })

  it('derives a clean display name from the email when only WOODSTACK_ADMIN_EMAIL is set', async () => {
    const t = await freshSeed({ WOODSTACK_ADMIN_EMAIL: 'jane.doe@acme.com' })
    const admin = members(t).find((m) => m.role === 'admin')!
    expect(admin.display_name).toBe('Jane Doe')
    expect(admin.initials).toBe('JD')
    expect(admin.email).toBe('jane.doe@acme.com')
    expect(displayNameFromEmail('jdoe@acme.com')).toBe('Jdoe')
    expect(displayNameFromEmail('mary_jane-watson+pm@acme.com')).toBe('Mary Jane Watson')
  })

  it('falls back to Avery Chen when neither env var is set', async () => {
    const t = await freshSeed()
    const rows = members(t)
    const admin = rows.find((m) => m.role === 'admin')!
    expect(admin.display_name).toBe('Avery Chen')
    expect(admin.username).toBe('avery')
    expect(admin.email).toBeNull()
    expect(rows).toHaveLength(4)
  })

  it('supports legacy WAYPOINT_ADMIN_* fallbacks', () => {
    const admin = resolveSeedAdmin({ WAYPOINT_ADMIN_NAME: 'Legacy Admin', WAYPOINT_ADMIN_EMAIL: 'Legacy@Example.com' })
    expect(admin).toMatchObject({ displayName: 'Legacy Admin', email: 'legacy@example.com', custom: true })
    const preferred = resolveSeedAdmin({ WOODSTACK_ADMIN_NAME: 'New', WAYPOINT_ADMIN_NAME: 'Old' })
    expect(preferred.displayName).toBe('New')
  })

  it('keeps demo teammate handles free when the admin name matches one', async () => {
    const t = await freshSeed({ WOODSTACK_ADMIN_NAME: 'Sam' })
    const rows = members(t)
    expect(rows).toHaveLength(4)
    expect(rows.find((m) => m.role === 'admin')!.username).not.toBe('sam')
  })

  it('never changes a workspace that already has people', async () => {
    setAdminEnv({})
    current = makeApp()
    createMember(current.ctx, { displayName: 'Avery Chen', username: 'avery', role: 'admin' })
    setAdminEnv({ WOODSTACK_ADMIN_NAME: 'Someone Else', WOODSTACK_ADMIN_EMAIL: 'someone@example.com' })
    const msg = await seedSample(current.ctx)
    expect(msg).toMatch(/already has people/)
    const rows = members(current)
    expect(rows).toHaveLength(1)
    expect(rows[0].display_name).toBe('Avery Chen')
  })

  it('logs in with the workspace password + seeded admin email (case-insensitive)', async () => {
    const t = await freshSeed({ WOODSTACK_ADMIN_NAME: 'Jamie Customer', WOODSTACK_ADMIN_EMAIL: 'jamie@example.com' })
    for (const path of ['/login', '/api/auth/login']) {
      const res = await post(t, path, { password: t.password, user: 'JAMIE@Example.com' })
      expect(res.status).toBe(200)
      expect(res.data.me.displayName ?? res.data.me.name).toBe('Jamie Customer')
      expect(res.data.me.role).toBe('admin')
    }
    const byEmailField = await post(t, '/api/auth/login', { password: t.password, email: 'jamie@example.com' })
    expect(byEmailField.status).toBe(200)
    const byName = await post(t, '/api/auth/login', { password: t.password, name: 'jamie customer' })
    expect(byName.status).toBe(200)
    expect(byName.data.me.role).toBe('admin')
    const unknown = await post(t, '/api/auth/login', { password: t.password, user: 'nobody@example.com' })
    expect(unknown.status).toBe(401)
  })

  it('logs in with the seeded admin email + WOODSTACK_ADMIN_PASSWORD when set', async () => {
    const t = await freshSeed({
      WOODSTACK_ADMIN_NAME: 'Jamie Customer',
      WOODSTACK_ADMIN_EMAIL: 'jamie@example.com',
      WOODSTACK_ADMIN_PASSWORD: 'personal-secret-1',
    })
    const admin = members(t).find((m) => m.role === 'admin')!
    expect(admin.password_hash).toMatch(/^scrypt\$/)
    const ok = await post(t, '/api/auth/login', { email: 'jamie@example.com', password: 'personal-secret-1' })
    expect(ok.status).toBe(200)
    expect(ok.data.me.id).toBe(admin.id)
    expect(ok.data.me.role).toBe('admin')
    const viaUser = await post(t, '/login', { user: 'jamie@example.com', password: 'personal-secret-1' })
    expect(viaUser.status).toBe(200)
    // Personal password replaces the shared workspace password for that account.
    const shared = await post(t, '/login', { user: 'jamie@example.com', password: t.password })
    expect(shared.status).toBe(401)
  })

  it('ignores a WOODSTACK_ADMIN_PASSWORD shorter than 8 characters', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = await freshSeed({ WOODSTACK_ADMIN_EMAIL: 'short@example.com', WOODSTACK_ADMIN_PASSWORD: 'short' })
    warn.mockRestore()
    const admin = members(t).find((m) => m.role === 'admin')!
    expect(admin.password_hash).toBeNull()
    const res = await post(t, '/login', { user: 'short@example.com', password: t.password })
    expect(res.status).toBe(200)
  })
})
