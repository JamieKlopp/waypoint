import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { boardHex, onColor } from '../shared/palette'
import { asset } from './api'
import { parseRoute } from './route'
import { useStore } from './store'

export interface HoverPerson {
  initials: string
  color: string
  displayName: string
  avatarUrl?: string | null
  username?: string
  id?: string
}

/** Open delay and close grace keep the card from flashing while the pointer crosses avatars. */
export const HOVER_OPEN_DELAY = 200
export const HOVER_CLOSE_DELAY = 150
const GAP = 8
const EDGE = 8

/** The People page already shows full profile rows, so no hover card there. */
export function hoverCardSuppressed(pathname = location.pathname): boolean {
  return parseRoute(pathname).name === 'people'
}

type Active = { anchor: HTMLElement; person: HoverPerson }
let active: Active | null = null
let openTimer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let pending: Active | null = null
const subscribers = new Set<(next: Active | null) => void>()

function emit() {
  for (const fn of subscribers) fn(active)
}

function clearTimers() {
  if (openTimer) clearTimeout(openTimer)
  if (closeTimer) clearTimeout(closeTimer)
  openTimer = undefined
  closeTimer = undefined
}

export function hideHoverCardNow() {
  clearTimers()
  pending = null
  if (active) {
    active = null
    emit()
  }
}

export function requestHoverCard(anchor: HTMLElement, person: HoverPerson) {
  if (hoverCardSuppressed() || !person.displayName) return
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = undefined
  }
  if (active) {
    // A card is already showing: switch to the new avatar right away, no flicker.
    if (openTimer) clearTimeout(openTimer)
    openTimer = undefined
    pending = null
    if (active.anchor !== anchor) {
      active = { anchor, person }
      emit()
    }
    return
  }
  if (openTimer && pending?.anchor === anchor) return
  if (openTimer) clearTimeout(openTimer)
  pending = { anchor, person }
  openTimer = setTimeout(() => {
    openTimer = undefined
    const next = pending
    pending = null
    if (!next || !next.anchor.isConnected || hoverCardSuppressed()) return
    active = next
    emit()
  }, HOVER_OPEN_DELAY)
}

export function releaseHoverCard(anchor: HTMLElement) {
  if (pending?.anchor === anchor) {
    if (openTimer) clearTimeout(openTimer)
    openTimer = undefined
    pending = null
  }
  if (active?.anchor !== anchor) return
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = setTimeout(() => {
    closeTimer = undefined
    if (active?.anchor === anchor) {
      active = null
      emit()
    }
  }, HOVER_CLOSE_DELAY)
}

const THEME_VARS = ['--card', '--ink', '--ink-soft', '--line', '--line-strong', '--paper', '--shadow', '--brand-yellow', '--sans']

function themeVarsFrom(anchor: HTMLElement): CSSProperties {
  const computed = getComputedStyle(anchor)
  const style: Record<string, string> = {}
  for (const name of THEME_VARS) {
    const value = computed.getPropertyValue(name).trim()
    if (value) style[name] = value
  }
  return style as CSSProperties
}

function usernameFor(person: HoverPerson): string | null {
  if (person.username) return person.username
  const members = useStore.getState().session?.members ?? []
  const byId = person.id ? members.find((m) => m.id === person.id) : undefined
  if (byId) return byId.username
  const same = members.filter((m) => m.displayName === person.displayName && m.initials === person.initials)
  return same.length === 1 ? same[0].username : null
}

function BigAvatar({ person }: { person: HoverPerson }) {
  const [failed, setFailed] = useState<string | null>(null)
  const hex = boardHex(person.color)
  if (person.avatarUrl && failed !== person.avatarUrl) {
    return (
      <span className="avatar has-photo avatar-hover-photo" style={{ background: 'var(--line)' }}>
        <img src={asset(person.avatarUrl)} alt="" draggable={false} onError={() => setFailed(person.avatarUrl ?? null)} />
      </span>
    )
  }
  return (
    <span className="avatar avatar-hover-photo" style={{ background: hex, color: onColor(hex) }}>
      {person.initials}
    </span>
  )
}

/** One floating profile card for the whole app, portalled to <body> so no overflow:hidden container can clip it. */
export function AvatarHoverLayer() {
  const [shown, setShown] = useState<Active | null>(active)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({ left: 0, top: 0, ready: false })
  const [theme, setTheme] = useState<CSSProperties>({})

  useEffect(() => {
    subscribers.add(setShown)
    const onScroll = () => hideHoverCardNow()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hideHoverCardNow()
    }
    const onPop = () => hideHoverCardNow()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    window.addEventListener('popstate', onPop)
    document.addEventListener('keydown', onKey)
    return () => {
      subscribers.delete(setShown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('popstate', onPop)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  useLayoutEffect(() => {
    if (!shown) {
      setPos({ left: 0, top: 0, ready: false })
      return
    }
    const card = ref.current
    if (!card || !shown.anchor.isConnected) {
      hideHoverCardNow()
      return
    }
    setTheme(themeVarsFrom(shown.anchor))
    const a = shown.anchor.getBoundingClientRect()
    const c = card.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    let top = a.bottom + GAP
    if (top + c.height > vh - EDGE && a.top - GAP - c.height >= EDGE) top = a.top - GAP - c.height
    top = Math.max(EDGE, Math.min(top, vh - EDGE - c.height))
    let left = a.left + a.width / 2 - c.width / 2
    left = Math.max(EDGE, Math.min(left, vw - EDGE - c.width))
    setPos({ left: Math.round(left), top: Math.round(top), ready: true })
  }, [shown])

  if (!shown || typeof document === 'undefined') return null
  const tag = usernameFor(shown.person)
  return createPortal(
    <div
      ref={ref}
      className="avatar-hover-card"
      role="tooltip"
      data-avatar-hover=""
      style={{ ...theme, left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
    >
      <BigAvatar person={shown.person} />
      <div className="avatar-hover-text">
        <div className="avatar-hover-name">{shown.person.displayName}</div>
        {tag && <div className="avatar-hover-tag">@{tag}</div>}
      </div>
    </div>,
    document.body,
  )
}
