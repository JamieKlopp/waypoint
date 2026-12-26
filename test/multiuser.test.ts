import { afterEach, describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { createMember } from '../src/server/services/members'
import { createBoard, addBoardMember } from '../src/server/services/boards'
import { hashPassword } from '../src/server/auth'

let t: TestApp | null = null
afterEach(() => {
  t?.cleanup()
  t = null
})

describe('Multi-user accounts and invite system', () => {
  it('supports invite creation, validation, acceptance, per-user login, and rejects shared password', async () => {
    t = makeApp()
    const adminCookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')

    // Admin creates invite for a new user
    const created = await api(t.app, adminCookie, '/api/admin/invites', json({ email: 'New.Person@Example.com', role: 'member' }))
    expect(created.status).toBe(201)
    expect(created.data.invite.email).toBe('new.person@example.com')
    expect(created.data.invite.role).toBe('member')
    expect(created.data.invite.status).toBe('pending')
    expect(created.data.token).toBeTruthy()
    expect(created.data.path).toBe(`/invite/${created.data.token}`)

    // Token is never stored in plaintext in DB
    const rawRow = t.ctx.db.get<{ token_hash: string }>('SELECT token_hash FROM invites WHERE id = ?', [created.data.invite.id])!
    expect(rawRow.token_hash).not.toBe(created.data.token)
    expect(rawRow.token_hash.length).toBe(64)

    // Public GET validates invite
    const pub = await t.app.request(`/api/invites/${created.data.token}`)
    expect(pub.status).toBe(200)
    const pubData = await pub.json()
    expect(pubData.email).toBe('new.person@example.com')
    expect(pubData.invitedByName).toBe('Jordan Lee')
    expect(pubData.suggestedName).toBe('New Person')

    // Short password rejected on accept
    const shortRes = await t.app.request(
      `/api/invites/${created.data.token}/accept`,
      json({ name: 'New Person', password: 'short' }),
    )
    expect(shortRes.status).toBe(400)

    // Accept invite -> sets session cookie & creates member
    const acceptRes = await t.app.request(
      `/api/invites/${created.data.token}/accept`,
      json({ name: 'New Person', password: 'my-strong-personal-pass-123' }),
    )
    expect(acceptRes.status).toBe(200)
    const acceptCookie = acceptRes.headers.get('set-cookie')?.split(';')[0]
    expect(acceptCookie).toBeTruthy()
    const acceptData = await acceptRes.json()
    expect(acceptData.me.email).toBe('new.person@example.com')
    expect(acceptData.me.username).toBe('newperson')
    expect(acceptData.me.hasPassword).toBe(true)

    // Single-use: second GET and second accept fail with 410
    const reuseGet = await t.app.request(`/api/invites/${created.data.token}`)
    expect(reuseGet.status).toBe(410)
    const reusePost = await t.app.request(
      `/api/invites/${created.data.token}/accept`,
      json({ name: 'Someone Else', password: 'another-strong-password-123' }),
    )
    expect(reusePost.status).toBe(410)

    // Invited user can sign in with their personal password
    const goodLogin = await t.app.request('/login', json({ user: 'new.person@example.com', password: 'my-strong-personal-pass-123' }))
    expect(goodLogin.status).toBe(200)

    // Shared site password is REJECTED for a user who has a personal password
    const sharedLogin = await t.app.request('/login', json({ user: 'new.person@example.com', password: t.password }))
    expect(sharedLogin.status).toBe(401)

    // Legacy fallback: Jordan (who has no personal password yet) can still log in with the shared site password
    const jordanLogin = await t.app.request('/login', json({ user: 'jordan.lee', password: t.password }))
    expect(jordanLogin.status).toBe(200)
    const jordanBlankLogin = await t.app.request('/login', json({ user: '', password: t.password }))
    expect(jordanBlankLogin.status).toBe(200)
  })

  it('links an existing imported member without email on invite acceptance (no duplicate)', async () => {
    t = makeApp()
    const adminCookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const jordan = t.ctx.db.get<any>("SELECT * FROM members WHERE username = 'jordan.lee'")!
    const alex = createMember(t.ctx, { displayName: 'Alex Rivera', username: 'alexrivera1', role: 'member' })
    const board = createBoard(t.ctx, { member: jordan, clientId: null }, { title: 'Launch Demo Board', visibility: 'private' })
    addBoardMember(t.ctx, { member: jordan, clientId: null }, board.id, alex.id, 'member')

    const created = await api(t.app, adminCookie, '/api/admin/invites', json({ email: 'alex.rivera@example.com', role: 'member' }))
    expect(created.status).toBe(201)

    const acceptRes = await t.app.request(
      `/api/invites/${created.data.token}/accept`,
      json({ name: 'Alex Rivera', password: 'alex-secret-password-99' }),
    )
    expect(acceptRes.status).toBe(200)
    const data = await acceptRes.json()
    expect(data.me.id).toBe(alex.id)
    expect(data.me.email).toBe('alex.rivera@example.com')
    expect(data.me.hasPassword).toBe(true)

    // Still only 2 members total (no duplicate created)
    const total = t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM members')!.n
    expect(total).toBe(2)

    // Alex immediately sees the private Launch Demo Board board via his preserved board membership
    const alexCookie = acceptRes.headers.get('set-cookie')!.split(';')[0]
    const boardsRes = await api(t.app, alexCookie, '/api/boards')
    expect(boardsRes.status).toBe(200)
    expect(boardsRes.data.boards.some((b: any) => b.id === board.id)).toBe(true)
  })

  it('handles invalid, revoked, and expired invites cleanly', async () => {
    let now = Date.parse('2026-12-21T12:00:00.000Z')
    t = makeApp()
    t.ctx.now = () => new Date(now)
    const adminCookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')

    // Unknown token -> 404
    const missing = await t.app.request('/api/invites/not-a-real-token')
    expect(missing.status).toBe(404)

    // Revoked invite -> 410
    const inv1 = await api(t.app, adminCookie, '/api/admin/invites', json({ email: 'revoked@example.com' }))
    const rev = await api(t.app, adminCookie, `/api/admin/invites/${inv1.data.invite.id}`, { method: 'DELETE' })
    expect(rev.status).toBe(200)
    expect(rev.data.invite.status).toBe('revoked')
    const revGet = await t.app.request(`/api/invites/${inv1.data.token}`)
    expect(revGet.status).toBe(410)

    // Expired invite -> 410
    const inv2 = await api(t.app, adminCookie, '/api/admin/invites', json({ email: 'expired@example.com' }))
    now += 8 * 86_400_000 // advance 8 days past 7-day expiry
    const expGet = await t.app.request(`/api/invites/${inv2.data.token}`)
    expect(expGet.status).toBe(410)
    const expPost = await t.app.request(
      `/api/invites/${inv2.data.token}/accept`,
      json({ name: 'Late User', password: 'late-user-password-123' }),
    )
    expect(expPost.status).toBe(410)
  })

  it('blocks non-admins from admin invite/member routes and from switching to other users', async () => {
    t = makeApp()
    const adminCookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const memberCookie = await asUser(t.app, t.password, 'Regular Member', 'regular.member')
    const jordan = t.ctx.db.get<any>("SELECT * FROM members WHERE username = 'jordan.lee'")!
    const regular = t.ctx.db.get<any>("SELECT * FROM members WHERE username = 'regular.member'")!

    // Non-admin blocked from admin invite & member endpoints
    expect((await api(t.app, memberCookie, '/api/admin/invites')).status).toBe(403)
    expect((await api(t.app, memberCookie, '/api/admin/invites', json({ email: 'a@b.com' }))).status).toBe(403)
    expect((await api(t.app, memberCookie, `/api/admin/members/${jordan.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'member' }) })).status).toBe(403)

    // Non-admin blocked from impersonating another user via Switch person
    const switchAttempt = await api(t.app, memberCookie, '/api/session/identity', json({ memberId: jordan.id }))
    expect(switchAttempt.status).toBe(403)

    // Admin cannot deactivate themselves
    const selfDeact = await api(t.app, adminCookie, `/api/admin/members/${jordan.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: false }),
    })
    expect(selfDeact.status).toBe(400)

    // Admin CAN update another member's role and deactivate them
    const patchRes = await api(t.app, adminCookie, `/api/admin/members/${regular.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'admin', active: false }),
    })
    expect(patchRes.status).toBe(200)
    expect(patchRes.data.role).toBe('admin')
    expect(patchRes.data.deactivated).toBe(true)
  })

  it('supports change-password flow from legacy site password to personal password and subsequent updates', async () => {
    t = makeApp()
    const jordanCookie = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')

    // Wrong current password rejected
    const badCur = await api(t.app, jordanCookie, '/api/account/password', json({ currentPassword: 'wrong', newPassword: 'new-personal-password-1' }))
    expect(badCur.status).toBe(400)

    // Short new password rejected
    const shortNew = await api(t.app, jordanCookie, '/api/account/password', json({ currentPassword: t.password, newPassword: 'short' }))
    expect(shortNew.status).toBe(400)

    // Set personal password using current site password
    const setRes = await api(t.app, jordanCookie, '/api/account/password', json({ currentPassword: t.password, newPassword: 'jordan-personal-pass-1' }))
    expect(setRes.status).toBe(200)
    expect(setRes.data.me.hasPassword).toBe(true)

    // Now shared site password no longer works for Jordan
    const sharedTry = await t.app.request('/login', json({ user: 'jordan.lee', password: t.password }))
    expect(sharedTry.status).toBe(401)

    // Personal password works
    const personalTry = await t.app.request('/login', json({ user: 'jordan.lee', password: 'jordan-personal-pass-1' }))
    expect(personalTry.status).toBe(200)

    // Update personal password again (site password rejected as currentPassword, personal password accepted)
    const oldSiteTry = await api(t.app, jordanCookie, '/api/account/password', json({ currentPassword: t.password, newPassword: 'jordan-personal-pass-2' }))
    expect(oldSiteTry.status).toBe(400)
    const updateRes = await api(t.app, jordanCookie, '/api/account/password', json({ currentPassword: 'jordan-personal-pass-1', newPassword: 'jordan-personal-pass-2' }))
    expect(updateRes.status).toBe(200)

    const personalTry2 = await t.app.request('/login', json({ user: 'jordan.lee', password: 'jordan-personal-pass-2' }))
    expect(personalTry2.status).toBe(200)
    void hashPassword
  })
})
