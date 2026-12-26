import type { Context } from 'hono'
import type { Visibility } from '../../shared/types'
import type { AuthState } from '../auth'
import { HttpError, badRequest } from '../util/errors'
import type { Actor } from '../services/rows'

export type AppEnv = { Variables: { auth: AuthState } }
export type AppContext = Context<AppEnv>

export function requireActor(c: AppContext): Actor {
  const auth = c.get('auth')
  if (!auth?.gate) throw new HttpError(401, 'unauthenticated', 'Sign in to continue')
  if (!auth.member) throw new HttpError(401, 'identity_required', 'Choose who is working')
  const client = c.req.header('x-waypoint-client') ?? ''
  return { member: auth.member, clientId: /^[A-Za-z0-9_-]{1,40}$/.test(client) ? client : null }
}

export function requireGate(c: AppContext): AuthState {
  const auth = c.get('auth')
  if (!auth?.gate) throw new HttpError(401, 'unauthenticated', 'Sign in to continue')
  return auth
}

export async function readJson(c: AppContext, limit = 1_000_000): Promise<Record<string, unknown>> {
  const text = await c.req.text()
  if (text.length > limit) throw badRequest('That request is too large')
  if (!text.trim()) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw badRequest('The request was not valid JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('Expected a JSON object')
  return value as Record<string, unknown>
}

export function strField(body: Record<string, unknown>, key: string, max = 5000): string | undefined {
  if (!(key in body) || body[key] === undefined) return undefined
  if (typeof body[key] !== 'string') throw badRequest(`${key} must be text`)
  return (body[key] as string).slice(0, max)
}

export function nullableStr(body: Record<string, unknown>, key: string, max = 5000): string | null | undefined {
  if (!(key in body)) return undefined
  if (body[key] === null || body[key] === '') return null
  if (typeof body[key] !== 'string') throw badRequest(`${key} must be text`)
  return (body[key] as string).slice(0, max)
}

export function boolField(body: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in body) || body[key] === undefined) return undefined
  if (typeof body[key] !== 'boolean') throw badRequest(`${key} must be true or false`)
  return body[key] as boolean
}

export function intField(body: Record<string, unknown>, key: string): number | undefined {
  if (!(key in body) || body[key] === undefined || body[key] === null) return undefined
  const value = body[key]
  if (typeof value !== 'number' || !Number.isInteger(value)) throw badRequest(`${key} must be a whole number`)
  return value
}

export function stringList(body: Record<string, unknown>, key: string): string[] | undefined {
  if (!(key in body) || body[key] === undefined) return undefined
  const value = body[key]
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw badRequest(`${key} must be a list of text values`)
  return value
}

export function visibilityField(body: Record<string, unknown>): Visibility | undefined {
  if (!('visibility' in body) || body.visibility === undefined) return undefined
  if (body.visibility !== 'private' && body.visibility !== 'workspace') {
    throw badRequest('Visibility must be private or workspace')
  }
  return body.visibility
}

export function relativePath(pathname: string, basePath: string): string {
  if (basePath === '/') return pathname
  const prefix = basePath.replace(/\/$/, '')
  if (pathname === prefix) return '/'
  if (pathname.startsWith(prefix + '/')) return pathname.slice(prefix.length)
  return pathname
}

export function isProtectedPath(pathname: string, basePath: string): boolean {
  const rel = relativePath(pathname, basePath)
  return rel === '/api' || rel.startsWith('/api/') || rel === '/files' || rel.startsWith('/files/')
}
