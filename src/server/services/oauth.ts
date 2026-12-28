import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Ctx } from '../context'
import { nowIso } from '../context'
import { newId, sha256 } from '../util/ids'
import { HttpError, badRequest, notFound } from '../util/errors'
import { audit, requireWorkspaceAdmin } from './admin'
import { parseScopes, type ApiScope, type ResolvedApiToken } from './apiTokens'
import { getMember } from './members'
import type { Actor, MemberRow } from './rows'

export const OAUTH_TOKEN_PREFIX = 'wo_live_'
export const OAUTH_SUPPORTED_SCOPES: ApiScope[] = ['read', 'write']
const AUTH_CODE_TTL_MS = 5 * 60_000
const ACCESS_TOKEN_TTL_SEC = 86_400 // 24 hours

interface OAuthClientRow {
  id: string
  workspace_id: string
  client_id: string
  name: string
  redirect_uris_json: string
  scopes_json: string
  member_id: string | null
  created_by: string | null
  created_at: string
  revoked_at: string | null
}

interface OAuthAuthCodeRow {
  code_hash: string
  workspace_id: string
  client_id: string
  member_id: string
  redirect_uri: string
  scopes_json: string
  code_challenge: string
  code_challenge_method: string
  expires_at: string
  used_at: string | null
  created_at: string
}

interface OAuthTokenRow {
  id: string
  workspace_id: string
  token_hash: string
  client_id: string
  member_id: string
  scopes_json: string
  expires_at: string
  created_at: string
  revoked_at: string | null
}

export interface OAuthClientInfo {
  id: string
  client_id: string
  name: string
  redirect_uris: string[]
  scopes: ApiScope[]
  member_id: string | null
  created_at: string
}

export function isOAuthToken(value: string | undefined | null): boolean {
  return !!value && /^wo_[A-Za-z0-9_-]{16,200}$/.test(value)
}

export function validateRedirectUri(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 500) throw badRequest('Invalid redirect_uri')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw badRequest('redirect_uri must be a valid absolute URL')
  }
  if (url.hash) throw badRequest('redirect_uri must not include a fragment')
  if (url.protocol === 'https:') return url.toString()
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return url.toString()
  }
  throw badRequest('redirect_uri must use https:// (or http://localhost / http://127.0.0.1 for local development)')
}

function normalizeOAuthScopes(raw: unknown): ApiScope[] {
  if (raw === undefined || raw === null || raw === '') return ['read']
  const list =
    typeof raw === 'string'
      ? raw.split(/[\s,]+/).filter(Boolean)
      : Array.isArray(raw)
        ? raw.filter((v): v is string => typeof v === 'string')
        : null
  if (!list || list.length === 0) throw badRequest('At least one valid scope (read, write) is required')
  for (const s of list) {
    if (s !== 'read' && s !== 'write') throw badRequest(`Unsupported OAuth scope: ${s}`)
  }
  const out: ApiScope[] = ['read']
  if (list.includes('write')) out.push('write')
  return out
}

function parseRedirectUris(json: string): string[] {
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : []
  } catch {
    return []
  }
}

export function registerOAuthClient(
  ctx: Ctx,
  actor: Actor,
  input: { name?: unknown; redirect_uris?: unknown; redirectUris?: unknown; scopes?: unknown; scope?: unknown; memberId?: unknown; member_id?: unknown },
): OAuthClientInfo {
  requireWorkspaceAdmin(actor)
  const name = (typeof input.name === 'string' ? input.name : '').trim().slice(0, 100) || 'MCP OAuth Client'
  const rawUris = input.redirect_uris ?? input.redirectUris
  if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
    throw badRequest('redirect_uris must be a non-empty array of 1 to 10 valid URLs')
  }
  const redirectUris = rawUris.map((u) => {
    if (typeof u !== 'string') throw badRequest('Each redirect_uri must be a string')
    return validateRedirectUri(u)
  })
  const scopes = normalizeOAuthScopes(input.scopes ?? input.scope ?? ['read', 'write'])

  const rawMemberId = typeof input.memberId === 'string' ? input.memberId : typeof input.member_id === 'string' ? input.member_id : null
  let memberId: string | null = null
  if (rawMemberId && rawMemberId.trim()) {
    const m = getMember(ctx, rawMemberId.trim())
    if (!m || m.deactivated_at || m.status === 'suspended') throw badRequest('Bound member_id must be an active workspace member')
    memberId = m.id
  }

  const id = newId('oc')
  const clientId = 'ws_client_' + randomBytes(16).toString('base64url')
  const now = nowIso(ctx)
  ctx.db.run(
    `INSERT INTO oauth_clients (id, workspace_id, client_id, name, redirect_uris_json, scopes_json, member_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ctx.workspaceId, clientId, name, JSON.stringify(redirectUris), JSON.stringify(scopes), memberId, actor.member.id, now],
  )
  audit(ctx, actor, 'oauth.client.register', { id: clientId, name }, `Registered OAuth 2.1 client "${name}"`, {
    scopes,
    memberId,
    redirectUriCount: redirectUris.length,
  })
  return { id, client_id: clientId, name, redirect_uris: redirectUris, scopes, member_id: memberId, created_at: now }
}

export function getOAuthClient(ctx: Ctx, clientId: string): OAuthClientRow | undefined {
  return ctx.db.get<OAuthClientRow>(
    'SELECT * FROM oauth_clients WHERE workspace_id = ? AND client_id = ? AND revoked_at IS NULL',
    [ctx.workspaceId, clientId],
  )
}

export function validateAuthorizationRequest(
  ctx: Ctx,
  input: {
    clientId: string
    redirectUri: string
    codeChallenge: string
    codeChallengeMethod: string
    scope?: string
    state?: string
  },
): { client: OAuthClientRow; redirectUri: string; scopes: ApiScope[]; codeChallenge: string; state: string | null } {
  const client = getOAuthClient(ctx, input.clientId)
  if (!client) throw badRequest('Unknown or revoked OAuth client_id')
  const allowedUris = parseRedirectUris(client.redirect_uris_json)
  if (!allowedUris.includes(input.redirectUri)) throw badRequest('redirect_uri is not registered for this client')
  if (input.codeChallengeMethod !== 'S256') throw badRequest('PKCE code_challenge_method must be S256 (OAuth 2.1)')
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(input.codeChallenge)) throw badRequest('Invalid PKCE code_challenge')

  const clientScopes = parseScopes(client.scopes_json)
  const requested = input.scope ? normalizeOAuthScopes(input.scope) : clientScopes
  const granted = requested.filter((s) => clientScopes.includes(s))
  if (granted.length === 0) throw badRequest('Requested scope is not permitted for this client')

  return {
    client,
    redirectUri: input.redirectUri,
    scopes: granted,
    codeChallenge: input.codeChallenge,
    state: input.state ? input.state.slice(0, 300) : null,
  }
}

export function issueAuthorizationCode(
  ctx: Ctx,
  sessionMember: MemberRow,
  input: {
    clientId: string
    redirectUri: string
    codeChallenge: string
    codeChallengeMethod: string
    scope?: string
    state?: string
  },
): { code: string; state: string | null; redirectUrl: string; scopes: ApiScope[] } {
  const req = validateAuthorizationRequest(ctx, input)
  // If client is bound to a specific member (e.g. an AI agent member), only a workspace admin can authorize on its behalf.
  let boundMemberId = sessionMember.id
  if (req.client.member_id) {
    if (req.client.member_id !== sessionMember.id && sessionMember.role !== 'admin') {
      throw new HttpError(403, 'forbidden', 'Only a workspace admin can authorize an OAuth client bound to another member or agent')
    }
    boundMemberId = req.client.member_id
  }

  const code = randomBytes(32).toString('base64url')
  const now = ctx.now()
  const expiresAt = new Date(now.getTime() + AUTH_CODE_TTL_MS).toISOString()
  ctx.db.run(
    `INSERT INTO oauth_auth_codes (code_hash, workspace_id, client_id, member_id, redirect_uri, scopes_json, code_challenge, code_challenge_method, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'S256', ?, ?)`,
    [sha256(code), ctx.workspaceId, req.client.client_id, boundMemberId, req.redirectUri, JSON.stringify(req.scopes), req.codeChallenge, expiresAt, now.toISOString()],
  )

  const url = new URL(req.redirectUri)
  url.searchParams.set('code', code)
  if (req.state) url.searchParams.set('state', req.state)
  return { code, state: req.state, redirectUrl: url.toString(), scopes: req.scopes }
}

function pkceMatches(codeVerifier: string, codeChallenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) return false
  const derived = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
  const a = Buffer.from(derived, 'utf8')
  const b = Buffer.from(codeChallenge, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function exchangeAuthorizationCode(
  ctx: Ctx,
  input: {
    grantType: string
    code: string
    redirectUri: string
    clientId: string
    codeVerifier: string
  },
): { access_token: string; token_type: 'Bearer'; expires_in: number; scope: string } {
  if (input.grantType !== 'authorization_code') {
    throw new HttpError(400, 'unsupported_grant_type', 'grant_type must be authorization_code')
  }
  if (!input.code || !input.clientId || !input.redirectUri || !input.codeVerifier) {
    throw new HttpError(400, 'invalid_request', 'code, client_id, redirect_uri, and code_verifier are required')
  }

  const row = ctx.db.get<OAuthAuthCodeRow>(
    'SELECT * FROM oauth_auth_codes WHERE workspace_id = ? AND code_hash = ?',
    [ctx.workspaceId, sha256(input.code)],
  )
  if (!row || row.used_at) {
    throw new HttpError(400, 'invalid_grant', 'Authorization code is invalid or already used')
  }
  const now = ctx.now()
  if (Date.parse(row.expires_at) <= now.getTime()) {
    throw new HttpError(400, 'invalid_grant', 'Authorization code has expired')
  }
  if (row.client_id !== input.clientId || row.redirect_uri !== input.redirectUri) {
    throw new HttpError(400, 'invalid_grant', 'client_id or redirect_uri does not match the authorization code')
  }

  // Mark code used immediately (single-use even if verifier fails).
  ctx.db.run('UPDATE oauth_auth_codes SET used_at = ? WHERE code_hash = ?', [now.toISOString(), row.code_hash])

  if (!pkceMatches(input.codeVerifier, row.code_challenge)) {
    throw new HttpError(400, 'invalid_grant', 'PKCE code_verifier verification failed')
  }

  const client = getOAuthClient(ctx, row.client_id)
  if (!client) throw new HttpError(400, 'invalid_client', 'OAuth client has been revoked')

  const member = getMember(ctx, row.member_id)
  if (!member || member.deactivated_at || member.status === 'suspended') {
    throw new HttpError(400, 'invalid_grant', 'Member account is no longer active')
  }

  const accessToken = OAUTH_TOKEN_PREFIX + randomBytes(32).toString('base64url')
  const id = newId('ot')
  const expiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SEC * 1000).toISOString()
  const scopes = parseScopes(row.scopes_json)
  ctx.db.run(
    `INSERT INTO oauth_tokens (id, workspace_id, token_hash, client_id, member_id, scopes_json, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ctx.workspaceId, sha256(accessToken), client.client_id, member.id, JSON.stringify(scopes), expiresAt, now.toISOString()],
  )

  audit(ctx, { member, clientId: 'oauth' }, 'oauth.token.issue', { id: client.client_id, name: client.name }, `Issued OAuth 2.1 access token for ${member.display_name} via "${client.name}"`, {
    tokenId: id,
    scopes,
  })

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SEC,
    scope: scopes.join(' '),
  }
}

export function resolveOAuthToken(ctx: Ctx, token: string): ResolvedApiToken | null {
  if (!isOAuthToken(token)) return null
  const row = ctx.db.get<OAuthTokenRow>(
    'SELECT * FROM oauth_tokens WHERE workspace_id = ? AND token_hash = ?',
    [ctx.workspaceId, sha256(token)],
  )
  if (!row || row.revoked_at) return null
  if (Date.parse(row.expires_at) <= ctx.now().getTime()) return null
  const member = getMember(ctx, row.member_id)
  if (!member || member.deactivated_at || member.status === 'suspended') return null
  return { id: row.id, member, scopes: parseScopes(row.scopes_json) }
}

export function revokeOAuthClient(ctx: Ctx, actor: Actor, clientId: string): void {
  requireWorkspaceAdmin(actor)
  const client = getOAuthClient(ctx, clientId)
  if (!client) throw notFound('OAuth client')
  const now = nowIso(ctx)
  ctx.db.run('UPDATE oauth_clients SET revoked_at = ? WHERE client_id = ?', [now, clientId])
  ctx.db.run('UPDATE oauth_tokens SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL', [now, clientId])
  audit(ctx, actor, 'oauth.client.revoke', { id: client.client_id, name: client.name }, `Revoked OAuth 2.1 client "${client.name}"`)
}
