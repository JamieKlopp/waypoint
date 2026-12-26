import {
  apiUrl,
  applyNativeAuth,
  assetUrl,
  fetchCredentials,
  isNativeApp,
  setSessionToken,
} from './serverUrl'

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export function basePath(): string {
  const meta = document.querySelector('meta[name="waypoint-base"]')?.getAttribute('content') || '/'
  if (!meta || meta.includes('%')) return '/'
  return meta.endsWith('/') ? meta : `${meta}/`
}

export function href(path: string): string {
  return basePath() + path.replace(/^\//, '')
}

/** Set only inside the Miro embed page. Files and backgrounds then load through the token-scoped /embed routes. */
let embedCtx: { boardId: string; token: string } | null = null
export function setEmbedContext(value: { boardId: string; token: string } | null): void {
  embedCtx = value
}

export function asset(url: string): string {
  if (!url) return url
  if (/^(https?:|data:|blob:)/i.test(url)) return url
  if (embedCtx) {
    const clean = url.replace(/^\//, '')
    const token = encodeURIComponent(embedCtx.token)
    const avatar = clean.match(/^files\/avatars\/([^/?#]+)(\?[^#]*)?$/)
    if (avatar) return href(`embed/api/boards/${embedCtx.boardId}/avatars/${avatar[1]}?token=${token}`)
    const file = clean.match(/^files\/([^/?#]+)\/([^?#]*)/)
    if (file) return href(`embed/api/boards/${embedCtx.boardId}/files/${file[1]}/${file[2]}?token=${token}`)
    if (/^api\/boards\/[^/?#]+\/background/.test(clean)) {
      const v = clean.match(/[?&]v=([^&#]*)/)?.[1]
      return href(`embed/api/boards/${embedCtx.boardId}/background?token=${token}${v ? `&v=${v}` : ''}`)
    }
  }
  return assetUrl(url, href(url))
}

function clientToken(): string {
  const key = 'waypoint-client'
  const fresh = () => Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 6)
  // Inside a third-party iframe (the Miro embed) the browser can block storage, and even reading
  // sessionStorage then throws a SecurityError. Fall back to an in-memory id so the page still loads.
  try {
    let value = sessionStorage.getItem(key)
    if (!value || !/^[A-Za-z0-9_-]{1,40}$/.test(value)) {
      value = fresh()
      sessionStorage.setItem(key, value)
    }
    return value
  } catch {
    return fresh()
  }
}

export const clientId = clientToken()

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('x-waypoint-client', clientId)
  applyNativeAuth(headers)
  const native = isNativeApp()
  if (native && (path === 'login' || path === 'api/auth/login' || /^api\/invites\/[^/]+\/accept$/.test(path))) {
    headers.set('x-waypoint-auth', 'bearer')
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  let res: Response
  try {
    res = await fetch(apiUrl(path), { ...(native ? { credentials: fetchCredentials() } : {}), ...init, headers })
  } catch {
    throw new ApiError(0, 'offline', 'The server could not be reached')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? safeJson(text) : null
  if (!res.ok) {
    const body = data && typeof data === 'object' ? (data as { error?: string; message?: string }) : {}
    if (res.status === 401 && path.startsWith('api/') && !path.startsWith('api/session')) {
      window.dispatchEvent(new CustomEvent('waypoint-unauthorized'))
    }
    throw new ApiError(res.status, body.error || 'error', body.message || 'The request failed')
  }
  if (native && data && typeof data === 'object' && typeof (data as { token?: unknown }).token === 'string') {
    await setSessionToken((data as { token: string }).token)
  }
  if (native && path === 'logout') await setSessionToken(null)
  return data as T
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
