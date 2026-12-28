import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { hideHoverCardNow, releaseHoverCard, requestHoverCard } from './avatarHover'
import { boardHex, onColor } from '../shared/palette'
import type { Member } from '../shared/types'
import { ApiError, asset } from './api'

export function messageOf(err: unknown): string {
  if (err instanceof ApiError) return err.message
  if (err instanceof Error) return err.message
  return 'Something went wrong'
}
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

export function Avatar({
  person,
  size = 28,
}: {
  person: { initials: string; color: string; displayName: string; avatarUrl?: string | null; username?: string; id?: string; memberType?: 'human' | 'agent' }
  size?: number
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  const style = { background: boardHex(person.color), color: onColor(boardHex(person.color)), width: size, height: size, fontSize: Math.max(10, size * 0.38) }

  // Profile hover card: pointer hover, plus keyboard focus on the avatar or on a control that wraps just this avatar.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const who = () => ({ initials: person.initials, color: person.color, displayName: person.displayName, avatarUrl: person.avatarUrl ?? null, username: person.username, id: person.id })
    const onEnter = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      requestHoverCard(el, who())
    }
    const onLeave = () => releaseHoverCard(el)
    const wrapper = el.parentElement?.closest(FOCUSABLE) as HTMLElement | null
    const focusTarget = wrapper && wrapper.querySelectorAll('.avatar').length === 1 ? wrapper : null
    const onFocus = (event: FocusEvent) => {
      const target = event.currentTarget as HTMLElement
      if (target.matches(':focus-visible')) requestHoverCard(el, who())
    }
    const onBlur = () => releaseHoverCard(el)
    const onDown = () => hideHoverCardNow()
    el.addEventListener('pointerenter', onEnter)
    el.addEventListener('pointerleave', onLeave)
    el.addEventListener('pointerdown', onDown)
    const keyTarget = focusTarget ?? el
    if (!focusTarget) el.tabIndex = 0
    keyTarget.addEventListener('focus', onFocus)
    keyTarget.addEventListener('blur', onBlur)
    return () => {
      el.removeEventListener('pointerenter', onEnter)
      el.removeEventListener('pointerleave', onLeave)
      el.removeEventListener('pointerdown', onDown)
      keyTarget.removeEventListener('focus', onFocus)
      keyTarget.removeEventListener('blur', onBlur)
      releaseHoverCard(el)
    }
  }, [person.initials, person.color, person.displayName, person.avatarUrl, person.username, person.id])

  const isAgent = person.memberType === 'agent'
  if (person.avatarUrl && failed !== person.avatarUrl) {
    return (
      <span
        ref={ref}
        className={isAgent ? 'avatar has-photo is-agent' : 'avatar has-photo'}
        aria-label={isAgent ? `${person.displayName} (AI Agent)` : person.displayName}
        title={isAgent ? `${person.displayName} (AI Agent)` : undefined}
        style={{ ...style, background: 'var(--line)' }}
      >
        <img src={asset(person.avatarUrl)} alt="" draggable={false} onError={() => setFailed(person.avatarUrl ?? null)} />
      </span>
    )
  }
  return (
    <span
      ref={ref}
      className={isAgent ? 'avatar is-agent' : 'avatar'}
      aria-label={isAgent ? `${person.displayName} (AI Agent)` : person.displayName}
      title={isAgent ? `${person.displayName} (AI Agent)` : undefined}
      style={style}
    >
      {person.initials}
    </span>
  )
}

export function AgentBadge() {
  return (
    <span className="agent-badge" title="AI Agent">
      AGENT
    </span>
  )
}

export function memberById(members: Member[], id: string): Member | undefined {
  return members.find((member) => member.id === id)
}

/** Fired on document when a Menu opens, so any other open Menu closes (one dropdown at a time). */
export const MENU_OPEN_EVENT = 'rw-menu-open'

export function Menu({
  label,
  children,
  align = 'left',
  buttonClass = 'icon-btn',
  onOpenChange,
}: {
  label: ReactNode
  children: ReactNode
  align?: 'left' | 'right'
  buttonClass?: string
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpenState] = useState(false)
  const openChangeRef = useRef(onOpenChange)
  openChangeRef.current = onOpenChange
  const setOpen = (next: boolean) => {
    setOpenState((prev) => {
      if (prev !== next) openChangeRef.current?.(next)
      return next
    })
  }
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const other = (event: Event) => {
      if ((event as CustomEvent<HTMLElement | null>).detail !== ref.current) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    document.addEventListener(MENU_OPEN_EVENT, other)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', key)
      document.removeEventListener(MENU_OPEN_EVENT, other)
    }
  }, [open])
  return (
    <div className="menu" ref={ref}>
      <button type="button" className={buttonClass} aria-expanded={open} aria-haspopup="menu" onClick={() => {
          const next = !open
          if (next) document.dispatchEvent(new CustomEvent(MENU_OPEN_EVENT, { detail: ref.current }))
          setOpen(next)
        }}>
        {label}
      </button>
      {open && (
        <div className={`menu-pop ${align === 'right' ? 'align-right' : ''}`} role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  )
}

export function MenuItem({ children, onClick, danger = false }: { children: ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" className={danger ? 'menu-item danger' : 'menu-item'} onClick={onClick}>
      {children}
    </button>
  )
}

export function Dialog({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [onClose])
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div
        className={wide ? 'dialog wide' : 'dialog'}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  return (
    <label className="field" htmlFor={id}>
      <span className="field-label">{label}</span>
      <span className="field-control" data-field={id}>
        {children}
      </span>
    </label>
  )
}

/** Text or textarea that offers workspace people after an @. */
export function MentionField({
  value,
  onChange,
  members,
  multiline = false,
  placeholder,
  rows = 3,
  onSubmit,
  onPasteImage,
  autoFocus = false,
  caretAtEnd = false,
}: {
  value: string
  onChange: (value: string) => void
  members: Member[]
  multiline?: boolean
  placeholder?: string
  rows?: number
  onSubmit?: () => void
  onPasteImage?: (file: File) => Promise<string>
  autoFocus?: boolean
  /** Put the text cursor after the existing text when the field mounts. */
  caretAtEnd?: boolean
}) {
  const [query, setQuery] = useState<string | null>(null)
  const ref = useRef<HTMLTextAreaElement | HTMLInputElement>(null)
  useEffect(() => {
    if (!caretAtEnd) return
    const el = ref.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const choices = members
    .filter((member) => !member.deactivated)
    .filter((member) => {
      if (query === null) return false
      const q = query.toLowerCase()
      return member.username.includes(q) || member.displayName.toLowerCase().includes(q)
    })
    .slice(0, 6)

  function syncQuery(next: string, caret: number) {
    const match = next.slice(0, caret).match(/(^|\s)@([a-z0-9._-]*)$/i)
    setQuery(match ? match[2].toLowerCase() : null)
  }

  function pick(username: string) {
    const el = ref.current
    const caret = el?.selectionStart ?? value.length
    const head = value.slice(0, caret).replace(/@([a-z0-9._-]*)$/i, `@${username} `)
    const next = head + value.slice(caret)
    onChange(next)
    setQuery(null)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(head.length, head.length)
    })
  }

  async function onPaste(event: React.ClipboardEvent) {
    const file = [...event.clipboardData.files].find((item) => item.type.startsWith('image/'))
    if (!file || !onPasteImage) return
    event.preventDefault()
    const markdown = await onPasteImage(file)
    const el = ref.current
    const caret = el?.selectionStart ?? value.length
    const next = `${value.slice(0, caret)}${markdown}${value.slice(caret)}`
    onChange(next)
  }

  const shared = {
    ref: ref as React.Ref<HTMLTextAreaElement & HTMLInputElement>,
    value,
    placeholder,
    autoFocus,
    onPaste,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      onChange(event.target.value)
      syncQuery(event.target.value, event.target.selectionStart ?? event.target.value.length)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (query !== null && event.key === 'Escape') {
        event.preventDefault()
        setQuery(null)
        return
      }
      if (query !== null && (event.key === 'Enter' || event.key === 'Tab') && choices[0]) {
        event.preventDefault()
        pick(choices[0].username)
        return
      }
      if (onSubmit && event.key === 'Enter' && (event.metaKey || event.ctrlKey || !multiline)) {
        event.preventDefault()
        onSubmit()
      }
    },
  }

  return (
    <div className="mention-field">
      {multiline ? <textarea rows={rows} {...shared} /> : <input type="text" {...shared} />}
      {query !== null && choices.length > 0 && (
        <div className="mention-pop" role="listbox">
          {choices.map((member) => (
            <button type="button" key={member.id} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(member.username)}>
              <Avatar person={member} size={22} />
              <span>
                {member.displayName} <span className="muted">@{member.username}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
