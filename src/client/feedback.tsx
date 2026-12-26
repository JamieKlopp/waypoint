import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { FeedbackItem, FeedbackKind, FeedbackStatus } from '../shared/types'
import { api } from './api'
import { ago } from './format'
import { parseRoute } from './route'
import { useStore } from './store'
import { messageOf } from './ui'

const TITLE_MAX = 200
const DETAILS_MAX = 4000

const STATUS_LABEL: Record<FeedbackStatus, string> = {
  open: 'Open',
  reviewed: 'Reviewed',
  done: 'Done',
  declined: 'Declined',
}
const STATUSES: FeedbackStatus[] = ['open', 'reviewed', 'done', 'declined']

function currentPlace(): { pagePath: string; boardId: string | null } {
  const pagePath = location.pathname
  const route = parseRoute(pagePath)
  return { pagePath, boardId: route.name === 'board' ? route.boardId : null }
}

/* ---------- Floating feedback window () ----------
   Non-modal: no backdrop, so the page behind stays visible and usable. Drag by the header,
   resize from the bottom-right grip. Position and size live in component state only, and the
   window mounts fresh on every open, so it always starts centered at its default size. */
type Box = { x: number; y: number; w: number; h: number }
const FB_MARGIN = 8
const FB_MIN_W = 300
const FB_MIN_H = 260
const FB_DEFAULT_W = 760
const FB_DEFAULT_H = 640

function viewport() {
  return { vw: window.innerWidth, vh: window.innerHeight }
}

function clampBox(b: Box): Box {
  const { vw, vh } = viewport()
  const maxW = Math.max(160, vw - FB_MARGIN * 2)
  const maxH = Math.max(160, vh - FB_MARGIN * 2)
  const w = Math.min(Math.max(b.w, Math.min(FB_MIN_W, maxW)), maxW)
  const h = Math.min(Math.max(b.h, Math.min(FB_MIN_H, maxH)), maxH)
  const x = Math.min(Math.max(b.x, FB_MARGIN), Math.max(FB_MARGIN, vw - FB_MARGIN - w))
  const y = Math.min(Math.max(b.y, FB_MARGIN), Math.max(FB_MARGIN, vh - FB_MARGIN - h))
  return { x, y, w, h }
}

function defaultBox(): Box {
  const { vw, vh } = viewport()
  const w = Math.min(FB_DEFAULT_W, vw - FB_MARGIN * 2)
  const h = Math.min(FB_DEFAULT_H, Math.round(vh * 0.86), vh - FB_MARGIN * 2)
  return clampBox({ x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w, h })
}

function FloatingFeedbackWindow({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const [box, setBox] = useState<Box>(defaultBox)
  const boxRef = useRef(box)
  boxRef.current = box
  const gesture = useRef<{ kind: 'move' | 'resize'; px: number; py: number; start: Box } | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    const onResize = () => setBox((b) => clampBox(b))
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  function begin(kind: 'move' | 'resize', event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if (kind === 'move' && (event.target as HTMLElement).closest('button, a, input, select, textarea')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { kind, px: event.clientX, py: event.clientY, start: boxRef.current }
  }
  function move(event: ReactPointerEvent<HTMLElement>) {
    const g = gesture.current
    if (!g) return
    const dx = event.clientX - g.px
    const dy = event.clientY - g.py
    if (g.kind === 'move') setBox(clampBox({ ...g.start, x: g.start.x + dx, y: g.start.y + dy }))
    else setBox(clampBox({ ...g.start, w: g.start.w + dx, h: g.start.h + dy }))
  }
  function end(event: ReactPointerEvent<HTMLElement>) {
    if (!gesture.current) return
    gesture.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* already released */
    }
  }

  return (
    <div
      className="fb-float"
      role="dialog"
      aria-modal="false"
      aria-label={title}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
    >
      <header
        className="dialog-head fb-float-head"
        title="Drag to move"
        onPointerDown={(e) => begin('move', e)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <h2>{title}</h2>
        <span className="fb-float-hint" aria-hidden="true">Drag to move · drag corner to resize</span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>
      <div className="dialog-body fb-float-body">{children}</div>
      <div
        className="fb-float-grip"
        role="separator"
        aria-label="Resize feedback window"
        title="Drag to resize"
        onPointerDown={(e) => begin('resize', e)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
    </div>
  )
}

export function FeedbackDialog({ isAdmin, onClose }: { isAdmin: boolean; onClose: () => void }) {
  const snapshot = useStore((s) => s.snapshot)
  const [tab, setTab] = useState<'submit' | 'list'>('submit')
  const [place] = useState(currentPlace)
  const [kind, setKind] = useState<FeedbackKind>('feature')
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [items, setItems] = useState<FeedbackItem[] | null>(null)
  const [listError, setListError] = useState('')
  const [statusFilter, setStatusFilter] = useState<'' | FeedbackStatus>('')

  const load = useCallback(async () => {
    setListError('')
    try {
      const q = statusFilter ? '?status=' + encodeURIComponent(statusFilter) : ''
      const res = await api<{ feedback: FeedbackItem[] }>('api/feedback' + q)
      setItems(res.feedback)
    } catch (err) {
      setListError(messageOf(err))
    }
  }, [statusFilter])

  useEffect(() => {
    if (tab === 'list') void load()
  }, [tab, load])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setSaved(false)
    if (!title.trim()) return setError('Enter a short title')
    if (!details.trim()) return setError('Add some details')
    setBusy(true)
    try {
      await api('api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          title: title.trim(),
          details: details.trim(),
          pagePath: place.pagePath,
          boardId: place.boardId ?? undefined,
        }),
      })
      setTitle('')
      setDetails('')
      setSaved(true)
      setItems(null)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const boardTitle = place.boardId && snapshot?.board.id === place.boardId ? snapshot.board.title : null
  const listLabel = isAdmin ? 'All feedback' : 'My feedback'

  return (
    <FloatingFeedbackWindow title="Feedback" onClose={onClose}>
      <div className="fb-tabs" role="tablist" aria-label="Feedback">
        <button type="button" role="tab" aria-selected={tab === 'submit'} className={tab === 'submit' ? 'fb-tab on' : 'fb-tab'} onClick={() => setTab('submit')}>
          Submit feedback
        </button>
        <button type="button" role="tab" aria-selected={tab === 'list'} className={tab === 'list' ? 'fb-tab on' : 'fb-tab'} onClick={() => setTab('list')}>
          {listLabel}
        </button>
      </div>

      {tab === 'submit' ? (
        <form className="fb-form" onSubmit={submit}>
          {saved && (
            <p className="banner fb-banner ok" role="status">
              Thanks — your feedback was saved.
            </p>
          )}
          <div className="fb-seg" role="radiogroup" aria-label="Feedback type">
            <button type="button" role="radio" aria-checked={kind === 'feature'} className={kind === 'feature' ? 'fb-seg-btn on' : 'fb-seg-btn'} onClick={() => setKind('feature')}>
              Feature request
            </button>
            <button type="button" role="radio" aria-checked={kind === 'bug'} className={kind === 'bug' ? 'fb-seg-btn on' : 'fb-seg-btn'} onClick={() => setKind('bug')}>
              Bug report
            </button>
          </div>
          <label className="field">
            <span className="field-label">Title</span>
            <input
              value={title}
              maxLength={TITLE_MAX}
              autoFocus
              placeholder={kind === 'bug' ? 'What went wrong?' : 'What would you like?'}
              onChange={(e) => {
                setTitle(e.target.value)
                setSaved(false)
              }}
            />
          </label>
          <label className="field">
            <span className="field-label">Details</span>
            <textarea
              value={details}
              maxLength={DETAILS_MAX}
              rows={6}
              placeholder={kind === 'bug' ? 'What did you do, what happened, and what did you expect?' : 'Describe the feature and how you would use it.'}
              onChange={(e) => {
                setDetails(e.target.value)
                setSaved(false)
              }}
            />
          </label>
          <p className="fb-attached muted">
            Attached: {place.pagePath}
            {boardTitle ? ' · board “' + boardTitle + '”' : ''}
          </p>
          {error && <p className="banner fb-banner bad">{error}</p>}
          <div className="fb-actions">
            <button type="button" className="ghost" onClick={onClose}>
              Close
            </button>
            <button type="submit" className="primary" disabled={busy || !title.trim() || !details.trim()}>
              {busy ? 'Sending…' : 'Submit feedback'}
            </button>
          </div>
        </form>
      ) : (
        <div className="fb-list-wrap">
          {isAdmin && (
            <label className="fb-filter">
              <span className="field-label">Show</span>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as '' | FeedbackStatus)}>
                <option value="">All statuses</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {listError && <p className="banner fb-banner bad">{listError}</p>}
          {items === null && !listError && <p className="muted">Loading…</p>}
          {items && items.length === 0 && (
            <p className="muted">{isAdmin ? 'No feedback yet.' : 'You have not sent any feedback yet.'}</p>
          )}
          {items && items.length > 0 && (
            <ul className="fb-list">
              {items.map((item) => (
                <FeedbackRow key={item.id} item={item} isAdmin={isAdmin} onChanged={(next) => setItems((prev) => prev?.map((x) => (x.id === next.id ? next : x)) ?? prev)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </FloatingFeedbackWindow>
  )
}

function FeedbackRow({ item, isAdmin, onChanged }: { item: FeedbackItem; isAdmin: boolean; onChanged: (next: FeedbackItem) => void }) {
  const [note, setNote] = useState(item.adminNote ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const noteChanged = note.trim() !== (item.adminNote ?? '')

  async function patch(body: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      const res = await api<{ feedback: FeedbackItem }>('api/feedback/' + encodeURIComponent(item.id), {
        method: 'PATCH',
        body: JSON.stringify(body),
      })
      onChanged(res.feedback)
      setNote(res.feedback.adminNote ?? '')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="fb-item">
      <div className="fb-item-head">
        <span className={'fb-kind fb-kind-' + item.kind}>{item.kind === 'bug' ? 'Bug' : 'Feature'}</span>
        <strong className="fb-title">{item.title}</strong>
        <span className={'fb-status fb-status-' + item.status}>{STATUS_LABEL[item.status]}</span>
      </div>
      <p className="fb-details">{item.details}</p>
      <div className="fb-meta muted">
        {isAdmin && <span>{item.submitterName}{item.submitterEmail ? ' · ' + item.submitterEmail : ''} · </span>}
        <span>{ago(item.createdAt)}</span>
        {item.boardTitle ? <span> · board “{item.boardTitle}”</span> : item.pagePath ? <span> · {item.pagePath}</span> : null}
      </div>
      {!isAdmin && item.adminNote && <p className="fb-note">Reply: {item.adminNote}</p>}
      {isAdmin && (
        <div className="fb-admin">
          <label className="fb-admin-status">
            <span className="field-label">Status</span>
            <select value={item.status} disabled={busy} onChange={(e) => void patch({ status: e.target.value })}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="fb-admin-note">
            <span className="field-label">Note (shown to the person who sent it)</span>
            <input value={note} maxLength={1000} disabled={busy} placeholder="Optional short note" onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="button" className="ghost" disabled={busy || !noteChanged} onClick={() => void patch({ adminNote: note })}>
            Save note
          </button>
        </div>
      )}
      {error && <p className="banner fb-banner bad">{error}</p>}
    </li>
  )
}
