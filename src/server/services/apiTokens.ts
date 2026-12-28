import { randomBytes } from 'node:crypto'
import type { Ctx } from '../context'
import { newId, sha256 } from '../util/ids'
import { HttpError, badRequest, forbidden, notFound } from '../util/errors'
import type { Actor, MemberRow } from './rows'
import { getMember } from './members'

export type ApiScope = 'read' | 'write'

export const API_TOKEN_PREFIX = 'wp_live_'

interface ApiTokenRow {
  id: string
  member_id: string
  name: string
  token_prefix: string
  token_hash: string
  scopes: string
  last_used_at: string | null
  expires_at: string | null
  revoked_at: string | null
  created_at: string
}

export interface ApiTokenInfo {
  id: string
  memberId: string
  name: string
  prefix: string
  scopes: ApiScope[]
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface ResolvedApiToken {
  id: string
  member: MemberRow
  scopes: ApiScope[]
}

export function parseScopes(raw: string): ApiScope[] {
  try {
    const value = JSON.parse(raw)
    if (Array.isArray(value)) return normalizeScopes(value)
  } catch {
    /* fall through to the comma-separated form */
  }
  return normalizeScopes(raw.split(',').map((s) => s.trim()))
}

function normalizeScopes(values: unknown[]): ApiScope[] {
  const out: ApiScope[] = []
  if (values.includes('read') || values.includes('write')) out.push('read')
  if (values.includes('write')) out.push('write')
  return out.length ? out : ['read']
}

function tokenDto(row: ApiTokenRow): ApiTokenInfo {
  return {
    id: row.id,
    memberId: row.member_id,
    name: row.name,
    prefix: row.token_prefix,
    scopes: parseScopes(row.scopes),
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }
}

/** True for credentials that look like Waypoint API tokens (as opposed to browser/mobile session tokens). */
export function isApiToken(value: string | undefined | null): boolean {
  return !!value && /^(?:wp|ws)_[A-Za-z0-9_-]{8,200}$/.test(value)
}

export function listApiTokens(ctx: Ctx, actor: Actor): ApiTokenInfo[] {
  const rows =
    actor.member.role === 'admin'
      ? ctx.db.all<ApiTokenRow>('SELECT * FROM api_tokens ORDER BY created_at DESC, id')
      : ctx.db.all<ApiTokenRow>('SELECT * FROM api_tokens WHERE member_id = ? ORDER BY created_at DESC, id', [actor.member.id])
  return rows.map(tokenDto)
}

export function listApiTokensForMember(ctx: Ctx, memberId: string): ApiTokenInfo[] {
  const rows = ctx.db.all<ApiTokenRow>('SELECT * FROM api_tokens WHERE member_id = ? ORDER BY created_at DESC, id', [memberId])
  return rows.map(tokenDto)
}

export function createApiTokenForMember(
  ctx: Ctx,
  targetMemberId: string,
  input: { name?: string; scopes?: unknown; expiresInDays?: unknown },
): { token: string; info: ApiTokenInfo } {
  const name = (input.name ?? '').trim().slice(0, 80) || 'API token'
  let scopes: ApiScope[] = ['read']
  if (input.scopes !== undefined) {
    if (!Array.isArray(input.scopes) || input.scopes.some((s) => s !== 'read' && s !== 'write')) {
      throw badRequest("scopes must be a list containing 'read' and/or 'write'")
    }
    if (input.scopes.length === 0) throw badRequest('Choose at least one scope')
    scopes = normalizeScopes(input.scopes)
  }
  let expiresAt: string | null = null
  if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== '') {
    const days = typeof input.expiresInDays === 'number' ? input.expiresInDays : Number(input.expiresInDays)
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw badRequest('expiresInDays must be a whole number from 1 to 3650')
    expiresAt = new Date(ctx.now().getTime() + days * 86_400_000).toISOString()
  }
  const active = ctx.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM api_tokens WHERE member_id = ? AND revoked_at IS NULL',
    [targetMemberId],
  )!.n
  if (active >= 50) throw badRequest('Revoke an unused token before creating another (limit 50 active tokens)')

  const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url')
  const id = newId('tk')
  ctx.db.run(
    `INSERT INTO api_tokens (id, member_id, name, token_prefix, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, targetMemberId, name, token.slice(0, 12), sha256(token), JSON.stringify(scopes), expiresAt, ctx.now().toISOString()],
  )
  const row = ctx.db.get<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ?', [id])!
  return { token, info: tokenDto(row) }
}

export function createApiToken(
  ctx: Ctx,
  actor: Actor,
  input: { name?: string; scopes?: unknown; expiresInDays?: unknown },
): { token: string; info: ApiTokenInfo } {
  return createApiTokenForMember(ctx, actor.member.id, input)
}

export function revokeApiToken(ctx: Ctx, actor: Actor, id: string): ApiTokenInfo {
  const row = ctx.db.get<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ?', [id])
  if (!row || (row.member_id !== actor.member.id && actor.member.role !== 'admin')) throw notFound('Token')
  if (!row.revoked_at) ctx.db.run('UPDATE api_tokens SET revoked_at = ? WHERE id = ?', [ctx.now().toISOString(), id])
  return tokenDto(ctx.db.get<ApiTokenRow>('SELECT * FROM api_tokens WHERE id = ?', [id])!)
}

/**
 * Looks up an API token presented as "Authorization: Bearer wp_...".
 * Returns null when the token is unknown, revoked, expired, or belongs to an inactive member.
 */
export function resolveApiToken(ctx: Ctx, token: string): ResolvedApiToken | null {
  if (!isApiToken(token)) return null
  const row = ctx.db.get<ApiTokenRow>('SELECT * FROM api_tokens WHERE token_hash = ?', [sha256(token)])
  if (!row || row.revoked_at) return null
  const now = ctx.now()
  if (row.expires_at && Date.parse(row.expires_at) <= now.getTime()) return null
  const member = getMember(ctx, row.member_id)
  if (!member || member.deactivated_at || member.status === 'suspended') return null
  // Record use at most once a minute so read-only traffic does not write on every request.
  if (!row.last_used_at || now.getTime() - Date.parse(row.last_used_at) > 60_000) {
    try {
      ctx.db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [now.toISOString(), row.id])
    } catch {
      /* usage tracking must never fail a request */
    }
  }
  return { id: row.id, member, scopes: parseScopes(row.scopes) }
}

export function requireWriteScope(scopes: ApiScope[] | null | undefined): void {
  if (scopes && !scopes.includes('write')) {
    throw new HttpError(403, 'insufficient_scope', 'This API token is read-only. Create a token with the write scope to make changes.')
  }
}

export function assertSessionAuth(apiToken: unknown, what = 'manage API tokens'): void {
  if (apiToken) throw forbidden(`Sign in to Woodstack to ${what}. API tokens cannot be used for this.`)
}
