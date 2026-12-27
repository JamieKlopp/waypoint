import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/server/config'
import { createCtx } from '../src/server/context'
import { createApp } from '../src/server/http/app'
import { resetLoginLimits } from '../src/server/auth'
import type { FetchLike } from '../src/server/services/oidcSso'
import { api, asUser } from './helpers'

const ISSUER = 'https://idp.example.com/oauth2/default'
const AUTH_ENDPOINT = 'https://idp.example.com/oauth2/default/v1/authorize'
const TOKEN_ENDPOINT = 'https://idp.example.com/oauth2/default/v1/token'
const JWKS_URI = 'https://idp.example.com/oauth2/default/v1/keys'
const CLIENT_ID = 'woodstack-test-client'
const CLIENT_SECRET = 'super-secret-oidc-client-value'

function b64urlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
}

function makeRsaKeypair(kid = 'test-key-1') {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }
  return { publicKey, privateKey, jwk, kid }
}

function signRs256Jwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const h = b64urlJson(header)
  const p = b64urlJson(payload)
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'ascii'), privateKey).toString('base64url')
  return `${h}.${p}.${sig}`
}

interface MockIdpState {
  jwk: Record<string, unknown>
  nextIdToken: string
  lastTokenRequestBody: URLSearchParams | null
}

function makeSsoApp(opts: { ssoEnabled: boolean; mockIdp?: MockIdpState }) {
  resetLoginLimits()
  const dir = mkdtempSync(path.join(tmpdir(), 'woodstack-sso-'))
  const password = 'correct horse battery'
  const config = loadConfig({
    WOODSTACK_PASSWORD: password,
    WOODSTACK_SEED: 'none',
    WOODSTACK_DATA_DIR: dir,
    WOODSTACK_ALLOW_SELF_SIGNUP: 'true',
    WOODSTACK_ENCRYPTION_KEY: 'test-enterprise-encryption-key-32bytes',
    WOODSTACK_SSO_ENABLED: opts.ssoEnabled ? 'true' : 'false',
    WOODSTACK_PUBLIC_URL: 'https://woodstack.example.com',
  })
  const ctx = createCtx(config, { inMemory: true })

  const oidcFetch: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return new Response(
        JSON.stringify({
          issuer: ISSUER,
          authorization_endpoint: AUTH_ENDPOINT,
          token_endpoint: TOKEN_ENDPOINT,
          jwks_uri: JWKS_URI,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (url === TOKEN_ENDPOINT) {
      if (opts.mockIdp) {
        opts.mockIdp.lastTokenRequestBody = new URLSearchParams(String(init?.body ?? ''))
      }
      return new Response(
        JSON.stringify({
          access_token: 'mock-access-token',
          token_type: 'Bearer',
          id_token: opts.mockIdp?.nextIdToken ?? '',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (url === JWKS_URI) {
      return new Response(JSON.stringify({ keys: opts.mockIdp ? [opts.mockIdp.jwk] : [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('Not found', { status: 404 })
  }

  const app = createApp(ctx, { oidcFetch })
  return {
    ctx,
    app,
    password,
    cleanup: () => {
      ctx.db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function startOidcFlow(app: ReturnType<typeof createApp>) {
  const res = await app.request('/api/auth/oidc/start', { redirect: 'manual' })
  expect(res.status).toBe(302)
  const location = res.headers.get('location')
  expect(location).toBeTruthy()
  const authUrl = new URL(location!)
  return {
    authUrl,
    state: authUrl.searchParams.get('state')!,
    nonce: authUrl.searchParams.get('nonce')!,
    codeChallenge: authUrl.searchParams.get('code_challenge')!,
    codeChallengeMethod: authUrl.searchParams.get('code_challenge_method')!,
  }
}

describe('Enterprise OIDC SSO', () => {
  it('fails closed when WOODSTACK_SSO_ENABLED is false', async () => {
    const t = makeSsoApp({ ssoEnabled: false })
    try {
      const providersRes = await t.app.request('/api/auth/sso/providers')
      expect(providersRes.status).toBe(200)
      expect(await providersRes.json()).toEqual({ enabled: false, providers: [] })

      const startRes = await t.app.request('/api/auth/oidc/start')
      expect(startRes.status).toBe(403)

      const cbRes = await t.app.request('/api/auth/oidc/callback?code=abc&state=xyz')
      expect(cbRes.status).toBe(403)
    } finally {
      t.cleanup()
    }
  })

  it('enforces admin-only RBAC on GET/PATCH /api/admin/sso, encrypts clientSecret at rest, and writes audit log', async () => {
    const t = makeSsoApp({ ssoEnabled: true })
    try {
      // First member becomes workspace admin; second member is regular member.
      const adminCookie = await asUser(t.app, t.password, 'Alice Admin', 'alice')
      const memberCookie = await asUser(t.app, t.password, 'Bob Member', 'bob')

      // Non-admin rejected with 403
      expect((await api(t.app, memberCookie, '/api/admin/sso')).status).toBe(403)
      expect(
        (
          await api(t.app, memberCookie, '/api/admin/sso', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: true, preset: 'okta', issuer: ISSUER, clientId: CLIENT_ID }),
          })
        ).status,
      ).toBe(403)

      // Admin can configure OIDC SSO
      const patchRes = await api(t.app, adminCookie, '/api/admin/sso', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          preset: 'okta',
          displayName: 'Okta Enterprise',
          issuer: ISSUER,
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          allowedDomains: ['acme.com'],
          jitProvisioning: true,
        }),
      })
      expect(patchRes.status).toBe(200)
      expect(patchRes.data.enabled).toBe(true)
      expect(patchRes.data.preset).toBe('okta')
      expect(patchRes.data.displayName).toBe('Okta Enterprise')
      expect(patchRes.data.hasClientSecret).toBe(true)
      expect(patchRes.data.clientSecret).toBeUndefined()

      // GET /api/admin/sso never exposes plaintext secret
      const getRes = await api(t.app, adminCookie, '/api/admin/sso')
      expect(getRes.status).toBe(200)
      expect(getRes.data.hasClientSecret).toBe(true)
      expect(JSON.stringify(getRes.data)).not.toContain(CLIENT_SECRET)

      // Stored meta JSON holds AES-256-GCM ciphertext, never plaintext secret
      const rawRow = t.ctx.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', ['sso_oidc_config_json'])
      expect(rawRow?.value).toBeTruthy()
      expect(rawRow!.value).not.toContain(CLIENT_SECRET)
      expect(JSON.parse(rawRow!.value).clientSecretEnc).toMatch(/^v1\./)

      // Audit log recorded sso_config_updated without secret
      const auditRow = t.ctx.db.get<{ action: string; details: string }>(
        "SELECT action, details FROM admin_audit_log WHERE action = 'sso_config_updated' ORDER BY id DESC LIMIT 1",
      )
      expect(auditRow?.action).toBe('sso_config_updated')
      expect(auditRow!.details).not.toContain(CLIENT_SECRET)
    } finally {
      t.cleanup()
    }
  })

  it('completes full Authorization Code + PKCE S256 round-trip, JIT-provisions member, sets session cookie, and reuses linked identity', async () => {
    const keys = makeRsaKeypair('rsa-2026-01')
    const mockIdp: MockIdpState = { jwk: keys.jwk, nextIdToken: '', lastTokenRequestBody: null }
    const t = makeSsoApp({ ssoEnabled: true, mockIdp })
    try {
      const adminCookie = await asUser(t.app, t.password, 'Alice Admin', 'alice')
      const save = await api(t.app, adminCookie, '/api/admin/sso', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          preset: 'okta',
          displayName: 'Okta',
          issuer: ISSUER,
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          allowedDomains: ['acme.com'],
          jitProvisioning: true,
        }),
      })
      expect(save.status).toBe(200)

      // Public providers endpoint exposes sanitized provider info
      const provRes = await t.app.request('/api/auth/sso/providers')
      expect(provRes.status).toBe(200)
      expect(await provRes.json()).toEqual({
        enabled: true,
        providers: [{ id: 'oidc', displayName: 'Okta', preset: 'okta' }],
      })

      // 1) First login: JIT provisions new member
      const flow1 = await startOidcFlow(t.app)
      expect(flow1.codeChallengeMethod).toBe('S256')
      expect(flow1.authUrl.origin + flow1.authUrl.pathname).toBe(AUTH_ENDPOINT)

      const nowSec = Math.floor(t.ctx.now().getTime() / 1000)
      mockIdp.nextIdToken = signRs256Jwt(
        keys.privateKey,
        { alg: 'RS256', kid: keys.kid, typ: 'JWT' },
        {
          iss: ISSUER,
          sub: 'okta-sub-42',
          aud: CLIENT_ID,
          exp: nowSec + 300,
          iat: nowSec,
          nonce: flow1.nonce,
          email: 'carol@acme.com',
          email_verified: true,
          name: 'Carol Engineer',
          preferred_username: 'carol',
        },
      )

      const cb1 = await t.app.request(`/api/auth/oidc/callback?code=auth-code-1&state=${encodeURIComponent(flow1.state)}`, {
        redirect: 'manual',
      })
      expect(cb1.status).toBe(302)
      expect(cb1.headers.get('location')).toBe('/')
      const setCookie = cb1.headers.get('set-cookie')
      expect(setCookie).toBeTruthy()
      const ssoCookie = setCookie!.split(';')[0]

      // Verify PKCE code_verifier & decrypted client_secret were sent to token_endpoint
      expect(mockIdp.lastTokenRequestBody).toBeTruthy()
      const verifier = mockIdp.lastTokenRequestBody!.get('code_verifier')!
      expect(createHash('sha256').update(verifier, 'ascii').digest('base64url')).toBe(flow1.codeChallenge)
      expect(mockIdp.lastTokenRequestBody!.get('client_secret')).toBe(CLIENT_SECRET)

      // Session cookie authenticates as the JIT-provisioned member (role: member, never admin)
      const sessionRes = await api(t.app, ssoCookie, '/api/session')
      expect(sessionRes.status).toBe(200)
      expect(sessionRes.data.me.email).toBe('carol@acme.com')
      expect(sessionRes.data.me.displayName).toBe('Carol Engineer')
      expect(sessionRes.data.me.role).toBe('member')

      // sso_identities row linked + sso_login_succeeded audited
      const idRows = t.ctx.db.all<{ member_id: string; subject: string }>(
        'SELECT member_id, subject FROM sso_identities WHERE provider_issuer = ?',
        [ISSUER],
      )
      expect(idRows).toHaveLength(1)
      expect(idRows[0].subject).toBe('okta-sub-42')
      expect(idRows[0].member_id).toBe(sessionRes.data.me.id)

      const successAudit = t.ctx.db.get<{ action: string; details: string }>(
        "SELECT action, details FROM admin_audit_log WHERE action = 'sso_login_succeeded' ORDER BY id DESC LIMIT 1",
      )
      expect(successAudit?.action).toBe('sso_login_succeeded')
      expect(JSON.parse(successAudit!.details).provisioned).toBe(true)

      // 2) Subsequent login reuses linked (issuer, sub) without creating a duplicate member
      const flow2 = await startOidcFlow(t.app)
      mockIdp.nextIdToken = signRs256Jwt(
        keys.privateKey,
        { alg: 'RS256', kid: keys.kid, typ: 'JWT' },
        {
          iss: ISSUER,
          sub: 'okta-sub-42',
          aud: CLIENT_ID,
          exp: nowSec + 300,
          iat: nowSec,
          nonce: flow2.nonce,
          email: 'carol@acme.com',
          email_verified: true,
          name: 'Carol Engineer',
        },
      )
      const cb2 = await t.app.request(`/api/auth/oidc/callback?code=auth-code-2&state=${encodeURIComponent(flow2.state)}`, {
        redirect: 'manual',
      })
      expect(cb2.status).toBe(302)
      const memberCount = t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM members')!.n
      expect(memberCount).toBe(2) // Alice Admin + Carol Engineer
      const secondAudit = t.ctx.db.get<{ details: string }>(
        "SELECT details FROM admin_audit_log WHERE action = 'sso_login_succeeded' ORDER BY id DESC LIMIT 1",
      )
      expect(JSON.parse(secondAudit!.details).provisioned).toBe(false)
    } finally {
      t.cleanup()
    }
  })

  it('rejects security violations (bad signature, alg:none, wrong nonce, wrong aud, expired exp, unverified email, disallowed domain, replayed state) and audits each', async () => {
    const keys = makeRsaKeypair('rsa-main')
    const wrongKeys = makeRsaKeypair('rsa-main')
    const mockIdp: MockIdpState = { jwk: keys.jwk, nextIdToken: '', lastTokenRequestBody: null }
    const t = makeSsoApp({ ssoEnabled: true, mockIdp })
    try {
      const adminCookie = await asUser(t.app, t.password, 'Alice Admin', 'alice')
      await api(t.app, adminCookie, '/api/admin/sso', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          preset: 'google',
          displayName: 'Google Workspace',
          issuer: ISSUER,
          clientId: CLIENT_ID,
          allowedDomains: ['acme.com'],
          jitProvisioning: true,
        }),
      })

      const nowSec = Math.floor(t.ctx.now().getTime() / 1000)
      const baseClaims = (nonce: string) => ({
        iss: ISSUER,
        sub: 'google-sub-99',
        aud: CLIENT_ID,
        exp: nowSec + 300,
        iat: nowSec,
        nonce,
        email: 'dave@acme.com',
        email_verified: true,
        name: 'Dave User',
      })

      const runCase = async (
        name: string,
        buildToken: (nonce: string) => string,
        expectedStatus: 401 | 403,
        expectedReason: string,
      ) => {
        const flow = await startOidcFlow(t.app)
        mockIdp.nextIdToken = buildToken(flow.nonce)
        const res = await t.app.request(`/api/auth/oidc/callback?code=c&state=${encodeURIComponent(flow.state)}`)
        expect(res.status, name).toBe(expectedStatus)
        const latestAudit = t.ctx.db.get<{ action: string; details: string }>(
          "SELECT action, details FROM admin_audit_log WHERE action = 'sso_login_failed' ORDER BY id DESC LIMIT 1",
        )
        expect(latestAudit?.action, name).toBe('sso_login_failed')
        expect(JSON.parse(latestAudit!.details).reason, name).toBe(expectedReason)
      }

      // 1. Invalid signature (signed with a different private key)
      await runCase(
        'invalid signature',
        (nonce) => signRs256Jwt(wrongKeys.privateKey, { alg: 'RS256', kid: keys.kid }, baseClaims(nonce)),
        401,
        'invalid_signature',
      )

      // 2. alg: none
      await runCase(
        'alg none',
        (nonce) => `${b64urlJson({ alg: 'none', typ: 'JWT' })}.${b64urlJson(baseClaims(nonce))}.fakesig`,
        401,
        'disallowed_algorithm',
      )

      // 3. Wrong nonce
      await runCase(
        'wrong nonce',
        () => signRs256Jwt(keys.privateKey, { alg: 'RS256', kid: keys.kid }, baseClaims('wrong-nonce-value')),
        401,
        'invalid_nonce',
      )

      // 4. Wrong audience
      await runCase(
        'wrong aud',
        (nonce) =>
          signRs256Jwt(keys.privateKey, { alg: 'RS256', kid: keys.kid }, { ...baseClaims(nonce), aud: 'other-client' }),
        401,
        'invalid_audience',
      )

      // 5. Expired token
      await runCase(
        'expired exp',
        (nonce) =>
          signRs256Jwt(keys.privateKey, { alg: 'RS256', kid: keys.kid }, { ...baseClaims(nonce), exp: nowSec - 120 }),
        401,
        'token_expired',
      )

      // 6. email_verified: false
      await runCase(
        'email_verified false',
        (nonce) =>
          signRs256Jwt(
            keys.privateKey,
            { alg: 'RS256', kid: keys.kid },
            { ...baseClaims(nonce), email_verified: false },
          ),
        403,
        'email_not_verified',
      )

      // 7. Disallowed email domain
      await runCase(
        'disallowed domain',
        (nonce) =>
          signRs256Jwt(
            keys.privateKey,
            { alg: 'RS256', kid: keys.kid },
            { ...baseClaims(nonce), email: 'outsider@evil.org' },
          ),
        403,
        'domain_not_allowed',
      )

      // 8. Replayed state (use a valid state once, then replay it)
      const flowReplay = await startOidcFlow(t.app)
      mockIdp.nextIdToken = signRs256Jwt(keys.privateKey, { alg: 'RS256', kid: keys.kid }, baseClaims(flowReplay.nonce))
      const firstCb = await t.app.request(
        `/api/auth/oidc/callback?code=c1&state=${encodeURIComponent(flowReplay.state)}`,
        { redirect: 'manual' },
      )
      expect(firstCb.status).toBe(302)

      const replayCb = await t.app.request(
        `/api/auth/oidc/callback?code=c1&state=${encodeURIComponent(flowReplay.state)}`,
      )
      expect(replayCb.status).toBe(401)
      const replayAudit = t.ctx.db.get<{ action: string; details: string }>(
        "SELECT action, details FROM admin_audit_log WHERE action = 'sso_login_failed' ORDER BY id DESC LIMIT 1",
      )
      expect(replayAudit?.action).toBe('sso_login_failed')
      expect(JSON.parse(replayAudit!.details).reason).toBe('invalid_state')
    } finally {
      t.cleanup()
    }
  })
})
