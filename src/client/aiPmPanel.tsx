import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { AiPmJob, AiPmJobStatus } from '../shared/types'
import { api } from './api'
import { ago } from './format'
import { messageOf } from './ui'

interface SpeechRecognitionAlternativeLike {
  transcript: string
}
interface SpeechRecognitionResultLike {
  isFinal: boolean
  length: number
  [index: number]: SpeechRecognitionAlternativeLike
}
interface SpeechRecognitionEventLike {
  resultIndex: number
  results: {
    length: number
    [index: number]: SpeechRecognitionResultLike
  }
}
interface SpeechRecognitionErrorEventLike {
  error: string
}
interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

const AI_PROVIDER_LABELS: Record<string, string> = {
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  xai: 'xAI (Grok)',
  ollama: 'Ollama',
}

const EXAMPLE_PROMPTS = [
  'Build a 4-week product launch plan with phases and milestones',
  'Add a QA & release phase after the last task',
  'Break the project into Design, Build, and Test with dependencies',
]

const STATUS_META: Record<AiPmJobStatus, { label: string; cls: string }> = {
  queued: { label: 'Queued', cls: 'queued' },
  running: { label: 'Building…', cls: 'running' },
  done: { label: 'Done', cls: 'done' },
  error: { label: 'Error', cls: 'error' },
}

type Box = { x: number; y: number; w: number; h: number }
const MARGIN = 12
const MIN_W = 320
const MIN_H = 320
const DEFAULT_W = 440
const DEFAULT_H = 520

function clampBox(b: Box): Box {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxW = Math.max(260, vw - MARGIN * 2)
  const maxH = Math.max(260, vh - MARGIN * 2)
  const w = Math.min(Math.max(b.w, Math.min(MIN_W, maxW)), maxW)
  const h = Math.min(Math.max(b.h, Math.min(MIN_H, maxH)), maxH)
  const x = Math.min(Math.max(b.x, MARGIN), Math.max(MARGIN, vw - MARGIN - w))
  const y = Math.min(Math.max(b.y, MARGIN), Math.max(MARGIN, vh - MARGIN - h))
  return { x, y, w, h }
}

function defaultBox(): Box {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const w = Math.min(DEFAULT_W, vw - MARGIN * 2)
  const h = Math.min(DEFAULT_H, Math.round(vh * 0.78), vh - MARGIN * 2)
  // Anchor bottom-right so the live Timeline / Gantt stays unobstructed on the left & top.
  return clampBox({ x: vw - w - 20, y: Math.max(88, vh - h - 24), w, h })
}

function upsertJob(list: AiPmJob[], incoming: AiPmJob): AiPmJob[] {
  const idx = list.findIndex((j) => j.id === incoming.id)
  if (idx >= 0) {
    const next = list.slice()
    next[idx] = incoming
    return next
  }
  return [incoming, ...list].slice(0, 25)
}

export function AiPmBuilderButton({
  open,
  onClick,
  variant = 'pm',
}: {
  open: boolean
  onClick: () => void
  variant?: 'pm' | 'cal'
}) {
  return (
    <button
      type="button"
      className={`${variant === 'pm' ? 'pm-btn ' : ''}ai-pm-trigger${open ? ' on' : ''}`}
      aria-pressed={open}
      onClick={onClick}
      data-ai-pm-trigger="true"
      title="Open real-time AI Project Builder (type or speak prompts to build tasks, phases, milestones & dependencies)"
    >
      <span className="ai-pm-spark" aria-hidden="true">✨</span>
      <span>AI Builder</span>
    </button>
  )
}

export function AiPmBuilderWindow({
  boardId,
  boardTitle,
  viewLabel,
  onClose,
  onRefresh,
}: {
  boardId: string
  boardTitle: string
  viewLabel: 'Timeline' | 'Gantt'
  onClose: () => void
  onRefresh: () => Promise<void> | void
}) {
  const [box, setBox] = useState<Box>(defaultBox)
  const boxRef = useRef(box)
  boxRef.current = box
  const gesture = useRef<{ kind: 'move' | 'resize'; px: number; py: number; start: Box } | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const refreshRef = useRef(onRefresh)
  refreshRef.current = onRefresh

  const [prompt, setPrompt] = useState('')
  const [jobs, setJobs] = useState<AiPmJob[]>([])
  const [loadingJobs, setLoadingJobs] = useState(true)
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; provider: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [applyingPlan, setApplyingPlan] = useState(false)
  const [undoingBatch, setUndoingBatch] = useState(false)
  const [planPreview, setPlanPreview] = useState<{
    plan: unknown
    source: 'ai' | 'heuristic'
    diff: {
      newLists: string[]
      reusedLists: string[]
      newLabels: string[]
      newCustomFields: Array<{ name: string; fieldType: string }>
      cardCount: number
      dependencyCount: number
      viewPreset: string | null
      defaultView: string | null
    }
  } | null>(null)
  const [lastBatch, setLastBatch] = useState<{ batchId: string; summary: string } | null>(null)
  const [error, setError] = useState('')

  // Voice dictation state
  const speechSupported = getSpeechRecognitionCtor() !== null
  const [listening, setListening] = useState(false)
  const [interimText, setInterimText] = useState('')
  const [voiceError, setVoiceError] = useState('')
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const voiceBaseRef = useRef('')
  const voiceFinalRef = useRef('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const stopVoice = useCallback(() => {
    const rec = recognitionRef.current
    recognitionRef.current = null
    if (rec) {
      rec.onresult = null
      rec.onerror = null
      rec.onend = null
      try {
        rec.stop()
      } catch {
        /* already stopped */
      }
    }
    setListening(false)
    setInterimText('')
  }, [])

  const startVoice = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) return
    setVoiceError('')
    const rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
    voiceBaseRef.current = prompt.trimEnd()
    voiceFinalRef.current = ''

    rec.onresult = (ev) => {
      let finals = ''
      let interim = ''
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i]
        const text = res[0]?.transcript ?? ''
        if (res.isFinal) finals += text
        else interim += text
      }
      voiceFinalRef.current = finals.trim()
      const combined = [voiceBaseRef.current, voiceFinalRef.current, interim.trim()].filter(Boolean).join(' ')
      setPrompt(combined)
      setInterimText(interim.trim())
    }

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        setVoiceError('Microphone permission was denied.')
      } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
        setVoiceError(`Voice input error: ${ev.error}`)
      }
      stopVoice()
    }

    rec.onend = () => {
      recognitionRef.current = null
      setListening(false)
      setInterimText('')
    }

    recognitionRef.current = rec
    try {
      rec.start()
      setListening(true)
    } catch {
      recognitionRef.current = null
      setListening(false)
      setVoiceError('Could not start microphone dictation.')
    }
  }, [prompt, stopVoice])

  const toggleVoice = useCallback(() => {
    if (listening) stopVoice()
    else startVoice()
  }, [listening, startVoice, stopVoice])

  // Cleanup voice on unmount
  useEffect(() => () => stopVoice(), [stopVoice])

  // Check whether the AI Project Builder has an AI provider (BYOAI) or webhook ready
  useEffect(() => {
    let active = true
    api<{ configured: boolean; provider: string }>('api/ai/status')
      .then((data) => {
        if (active) setAiStatus(data)
      })
      .catch(() => {
        /* non-fatal */
      })
    return () => {
      active = false
    }
  }, [boardId])

  // Load recent jobs on open
  useEffect(() => {
    let active = true
    setLoadingJobs(true)
    api<{ jobs: AiPmJob[] }>(`api/boards/${boardId}/ai-pm`)
      .then((data) => {
        if (!active) return
        setJobs(Array.isArray(data.jobs) ? data.jobs : [])
      })
      .catch(() => {
        /* non-fatal */
      })
      .finally(() => {
        if (active) setLoadingJobs(false)
      })
    return () => {
      active = false
    }
  }, [boardId])

  // Subscribe to real-time SSE ai_pm_update events
  useEffect(() => {
    const onAiPm = (ev: Event) => {
      const detail = (ev as CustomEvent<{ boardId?: string; job?: AiPmJob | null }>).detail
      if (!detail || detail.boardId !== boardId || !detail.job) return
      const job = detail.job
      setJobs((prev) => upsertJob(prev, job))
      if (job.status === 'done') {
        void refreshRef.current()
      }
    }
    window.addEventListener('waypoint-ai-pm', onAiPm)
    return () => window.removeEventListener('waypoint-ai-pm', onAiPm)
  }, [boardId])

  // Escape & window resize clamping
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        stopVoice()
        closeRef.current()
      }
    }
    const onResize = () => setBox((b) => clampBox(b))
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [stopVoice])

  // Focus textarea on mount
  useEffect(() => {
    textareaRef.current?.focus()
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

  async function submitPrompt() {
    const text = prompt.trim()
    if (!text || submitting) return
    if (listening) stopVoice()
    setSubmitting(true)
    setError('')
    try {
      const res = await api<{ job: AiPmJob }>(`api/boards/${boardId}/ai-pm`, {
        method: 'POST',
        body: JSON.stringify({ prompt: text }),
      })
      if (res.job) setJobs((prev) => upsertJob(prev, res.job))
      setPrompt('')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSubmitting(false)
    }
  }

  async function handlePreviewPlan() {
    const text = prompt.trim()
    if (!text || previewing || submitting) return
    if (listening) stopVoice()
    setPreviewing(true)
    setError('')
    try {
      const res = await api<typeof planPreview>(`api/boards/${boardId}/ai-plan/preview`, {
        method: 'POST',
        body: JSON.stringify({ prompt: text }),
      })
      setPlanPreview(res)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setPreviewing(false)
    }
  }

  async function handleApplyPreview() {
    if (!planPreview || applyingPlan) return
    setApplyingPlan(true)
    setError('')
    try {
      const res = await api<{ result: { summary: string }; batchId: string }>(`api/boards/${boardId}/ai-plan/apply`, {
        method: 'POST',
        body: JSON.stringify({ plan: planPreview.plan }),
      })
      setLastBatch({ batchId: res.batchId, summary: res.result.summary })
      setPlanPreview(null)
      setPrompt('')
      await refreshRef.current()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setApplyingPlan(false)
    }
  }

  async function handleUndoBatch() {
    if (!lastBatch || undoingBatch) return
    setUndoingBatch(true)
    setError('')
    try {
      await api(`api/boards/${boardId}/ai-plan/${encodeURIComponent(lastBatch.batchId)}/undo`, {
        method: 'POST',
      })
      setLastBatch(null)
      await refreshRef.current()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setUndoingBatch(false)
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    void submitPrompt()
  }

  function handleTextareaKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void submitPrompt()
    }
  }

  const activeJob = jobs.find((j) => j.status === 'queued' || j.status === 'running')

  const panel = (
    <div
      className="ai-pm-float"
      role="dialog"
      aria-modal="false"
      aria-label="AI Project Builder"
      data-ai-pm-window="true"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
    >
      <header
        className="dialog-head ai-pm-head"
        title="Drag to move"
        onPointerDown={(e) => begin('move', e)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <div className="ai-pm-head-title">
          <span className="ai-pm-spark" aria-hidden="true">✨</span>
          <h2>AI Project Builder</h2>
          <span className="ai-pm-view-tag">{viewLabel}</span>
        </div>
        <button type="button" className="icon-btn" onClick={() => { stopVoice(); onClose() }} aria-label="Close AI Project Builder">
          ×
        </button>
      </header>

      <div className="ai-pm-body">
        <p className="ai-pm-intro">
          Type or speak a project plan for <strong>{boardTitle}</strong>. Tasks, nested phases, milestones, and dependencies will appear live on your {viewLabel.toLowerCase()}.
        </p>

        {aiStatus && !aiStatus.configured && (
          <p className="banner bad ai-pm-banner" role="status" data-ai-pm-unconfigured="true">
            No AI provider is connected yet. A workspace admin can connect one under AI Connectors, BYOAI Provider.
          </p>
        )}
        {aiStatus?.configured && aiStatus.provider !== 'webhook' && (
          <p className="muted ai-pm-provider" data-ai-pm-provider={aiStatus.provider}>
            Runs on this workspace&apos;s own {AI_PROVIDER_LABELS[aiStatus.provider] ?? 'AI'} account.
          </p>
        )}

        <form className="ai-pm-form" onSubmit={handleSubmit}>
          <div className="ai-pm-textarea-wrap">
            <textarea
              ref={textareaRef}
              className="ai-pm-textarea"
              rows={4}
              maxLength={4000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="Describe phases, tasks, dates, milestones, or dependencies to build…"
              aria-label="Project prompt"
              disabled={submitting}
            />
            {listening && (
              <div className="ai-pm-listening-bar" role="status" aria-live="polite">
                <span className="ai-pm-pulse-dot" aria-hidden="true" />
                <span>Listening…{interimText ? ` “${interimText}”` : ' speak your project plan'}</span>
              </div>
            )}
          </div>

          <div className="ai-pm-actions">
            <button
              type="button"
              className={`ai-pm-mic-btn${listening ? ' listening' : ''}`}
              onClick={toggleVoice}
              disabled={!speechSupported || submitting}
              aria-pressed={listening}
              aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
              title={
                speechSupported
                  ? listening
                    ? 'Stop voice dictation'
                    : 'Speak your prompt using your microphone'
                  : 'Voice input is not supported in this browser'
              }
              data-ai-pm-mic="true"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <line x1="12" y1="17" x2="12" y2="22" />
                <line x1="8" y1="22" x2="16" y2="22" />
              </svg>
              <span>{listening ? 'Stop' : 'Speak'}</span>
            </button>

            <span className="ai-pm-shortcut-hint" aria-hidden="true">⌘/Ctrl+Enter</span>

            <button
              type="button"
              className="ghost ai-pm-preview-btn"
              disabled={previewing || submitting || !prompt.trim()}
              onClick={() => void handlePreviewPlan()}
              title="Preview full board schema (lists, custom fields, labels, cards, dependencies) before applying"
            >
              {previewing ? 'Previewing…' : 'Preview schema'}
            </button>

            <button
              type="submit"
              className="primary ai-pm-submit"
              disabled={submitting || !prompt.trim()}
            >
              {submitting ? 'Sending…' : activeJob ? 'Queue prompt' : 'Build project'}
            </button>
          </div>
        </form>

        {planPreview && (
          <div className="ai-pm-preview-card" role="region" aria-label="Board schema preview">
            <div className="ai-pm-preview-head">
              <strong>Board Schema Diff</strong>
              <span className="pill">{planPreview.source === 'ai' ? 'BYOAI' : 'Starter template'}</span>
            </div>
            <ul className="ai-pm-diff-list">
              <li>
                Lists: +{planPreview.diff.newLists.length} new
                {planPreview.diff.reusedLists.length ? ` (${planPreview.diff.reusedLists.length} reused)` : ''}
                {planPreview.diff.newLists.length ? ` — ${planPreview.diff.newLists.join(', ')}` : ''}
              </li>
              <li>Tasks: +{planPreview.diff.cardCount} · Dependencies: +{planPreview.diff.dependencyCount}</li>
              {planPreview.diff.newCustomFields.length > 0 && (
                <li>
                  Custom fields: +{planPreview.diff.newCustomFields.map((f) => `${f.name} (${f.fieldType})`).join(', ')}
                </li>
              )}
              {planPreview.diff.newLabels.length > 0 && (
                <li>Labels: +{planPreview.diff.newLabels.join(', ')}</li>
              )}
              {(planPreview.diff.defaultView || planPreview.diff.viewPreset) && (
                <li>
                  View: {[planPreview.diff.defaultView, planPreview.diff.viewPreset].filter(Boolean).join(' · ')}
                </li>
              )}
            </ul>
            <div className="ai-pm-preview-actions">
              <button type="button" className="ghost" onClick={() => setPlanPreview(null)} disabled={applyingPlan}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => void handleApplyPreview()} disabled={applyingPlan}>
                {applyingPlan ? 'Applying…' : 'Apply full board'}
              </button>
            </div>
          </div>
        )}

        {lastBatch && (
          <div className="ai-pm-undo-banner" role="status">
            <span>{lastBatch.summary}</span>
            <button type="button" className="ghost" onClick={() => void handleUndoBatch()} disabled={undoingBatch}>
              {undoingBatch ? 'Undoing…' : 'Undo build'}
            </button>
          </div>
        )}

        {error && (
          <p className="banner bad ai-pm-banner" role="alert">
            {error}
          </p>
        )}
        {voiceError && (
          <p className="banner bad ai-pm-banner" role="alert">
            {voiceError}
          </p>
        )}

        <div className="ai-pm-examples" aria-label="Example prompts">
          <span className="ai-pm-section-label">Try an example</span>
          <div className="ai-pm-chips">
            {EXAMPLE_PROMPTS.map((ex) => (
              <button
                key={ex}
                type="button"
                className="ai-pm-chip"
                onClick={() => {
                  setPrompt(ex)
                  textareaRef.current?.focus()
                }}
              >
                {ex}
              </button>
            ))}
          </div>
        </div>

        <div className="ai-pm-feed">
          <span className="ai-pm-section-label">
            Activity{jobs.length > 0 ? ` (${jobs.length})` : ''}
          </span>
          {loadingJobs && jobs.length === 0 ? (
            <p className="ai-pm-empty">Loading recent runs…</p>
          ) : jobs.length === 0 ? (
            <p className="ai-pm-empty">No AI builds on this board yet. Enter or speak a prompt above to start.</p>
          ) : (
            <ul className="ai-pm-job-list">
              {jobs.map((job) => {
                const meta = STATUS_META[job.status] ?? STATUS_META.queued
                const counts: string[] = []
                if (job.createdCount > 0) counts.push(`${job.createdCount} created`)
                if (job.updatedCount > 0) counts.push(`${job.updatedCount} updated`)
                if (job.dependencyCount > 0) counts.push(`${job.dependencyCount} ${job.dependencyCount === 1 ? 'dependency' : 'dependencies'}`)
                return (
                  <li key={job.id} className={`ai-pm-job status-${meta.cls}`}>
                    <div className="ai-pm-job-top">
                      <span className={`ai-pm-badge status-${meta.cls}`}>
                        {(job.status === 'queued' || job.status === 'running') && (
                          <span className="ai-pm-spinner" aria-hidden="true" />
                        )}
                        {meta.label}
                      </span>
                      <span className="ai-pm-job-time">{ago(job.updatedAt)}</span>
                    </div>
                    <p className="ai-pm-job-prompt">{job.prompt}</p>
                    {(job.summary || job.message) && (
                      <p className="ai-pm-job-msg">{job.summary || job.message}</p>
                    )}
                    {job.status === 'done' && counts.length > 0 && (
                      <p className="ai-pm-job-counts">{counts.join(' · ')}</p>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      <div
        className="ai-pm-grip"
        role="separator"
        aria-label="Resize AI Project Builder window"
        title="Drag to resize"
        onPointerDown={(e) => begin('resize', e)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
    </div>
  )

  return panel
}
