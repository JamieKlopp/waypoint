import { useEffect, useState } from 'react'
import { href } from './api'

export type Route =
  | { name: 'home' }
  | { name: 'my-work' }
  | { name: 'search' }
  | { name: 'people' }
  | { name: 'profile' }
  | { name: 'import' }
  | { name: 'jira' }
  | { name: 'admin' }
  | { name: 'invite'; token: string }
  | { name: 'intake'; slug: string }
  | { name: 'attachment'; attachmentId: string }
  | { name: 'board'; boardId: string; view: 'board' | 'archive' | 'activity' | 'card' | 'calendar' | 'timeline' | 'gantt' | 'table' | 'workload'; cardId?: string }

export function parseRoute(pathname = location.pathname): Route {
  const base = basePrefix()
  let path = pathname
  if (base && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || '/'
  if (!path.startsWith('/')) path = `/${path}`
  const parts = path.split('/').filter(Boolean)
  if (parts[0] === 'my-work') return { name: 'my-work' }
  if (parts[0] === 'search') return { name: 'search' }
  if (parts[0] === 'people') return { name: 'people' }
  if (parts[0] === 'profile') return { name: 'profile' }
  if (parts[0] === 'import') return { name: 'import' }
  if (parts[0] === 'jira') return { name: 'jira' }
  if (parts[0] === 'admin') return { name: 'admin' }
  if (parts[0] === 'invite' && parts[1]) return { name: 'invite', token: decodeURIComponent(parts[1]) }
  if (parts[0] === 'intake' && parts[1]) return { name: 'intake', slug: decodeURIComponent(parts[1]) }
  if (parts[0] === 'view' && parts[1] === 'attachment' && parts[2]) return { name: 'attachment', attachmentId: decodeURIComponent(parts[2]) }
  if (parts[0] === 'b' && parts[1]) {
    const boardId = decodeURIComponent(parts[1])
    if (parts[2] === 'archive') return { name: 'board', boardId, view: 'archive' }
    if (parts[2] === 'activity') return { name: 'board', boardId, view: 'activity' }
    if (parts[2] === 'c' && parts[3]) return { name: 'board', boardId, view: 'card', cardId: decodeURIComponent(parts[3]) }
    if (parts[2] === 'calendar' || parts[2] === 'timeline' || parts[2] === 'gantt' || parts[2] === 'table' || parts[2] === 'workload') return { name: 'board', boardId, view: parts[2] }
    return { name: 'board', boardId, view: 'board' }
  }
  return { name: 'home' }
}

function basePrefix(): string {
  const root = href('').replace(/\/$/, '')
  if (!root || root === '/' || root.includes('%')) return ''
  try {
    return new URL(root, location.origin).pathname.replace(/\/$/, '')
  } catch {
    return ''
  }
}

export function go(path: string) {
  const next = new URL(href(path), location.origin)
  const target = `${next.pathname}${next.search}${next.hash}`
  const current = `${location.pathname}${location.search}${location.hash}`
  if (target === current) return
  history.pushState({}, '', target)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function boardPath(id: string, extra = ''): string {
  return `b/${encodeURIComponent(id)}${extra}`
}

export function useRoute(): Route {
  const [path, setPath] = useState(() => location.pathname + location.search)
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search)
    window.addEventListener('popstate', on)
    return () => window.removeEventListener('popstate', on)
  }, [])
  void path
  return parseRoute()
}
