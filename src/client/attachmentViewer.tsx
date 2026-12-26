import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Attachment } from '../shared/types'
import { asset, href } from './api'
import { applyNativeAuth, fetchCredentials, isNativeApp } from './serverUrl'

/** On the web, same-origin cookies. In the native apps, the Bearer session token. */
export function nativeFetchInit(): RequestInit {
  if (!isNativeApp()) return { credentials: 'same-origin' }
  const headers = new Headers()
  applyNativeAuth(headers)
  return { credentials: fetchCredentials(), headers }
}
import { renderMarkdown } from './markdown'
import { messageOf } from './ui'

export type ViewerKind = 'image' | 'pdf' | 'office' | 'text' | 'audio' | 'video' | 'other'

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'log', 'xml', 'yaml', 'yml'])
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac'])
const VIDEO_EXT = new Set(['mp4', 'webm', 'm4v', 'mov'])
const OFFICE_EXT = new Set(['docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'pptx', 'ppt', 'odp'])
const OFFICE_MIME = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.oasis.opendocument.text',
  'application/rtf',
  'text/rtf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.presentation',
])

function extOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,8})(?:[?#].*)?$/)
  return m ? m[1] : ''
}

function pathExt(url: string): string {
  try {
    return extOf(new URL(url, 'https://local.invalid').pathname)
  } catch {
    return extOf(url)
  }
}

/** How the in-card viewer should show this attachment. HTML and SVG are never previewed inline. */
export function viewerKind(file: Attachment): ViewerKind {
  const mime = (file.mimeType || '').split(';')[0].trim().toLowerCase()
  if (file.kind === 'link') {
    const ext = pathExt(file.url || file.name)
    if (IMAGE_EXT.has(ext)) return 'image'
    if (ext === 'pdf') return 'pdf'
    return 'other'
  }
  const ext = extOf(file.name)
  if (mime === 'image/svg+xml' || ext === 'svg' || mime === 'text/html' || ext === 'html' || ext === 'htm') return 'other'
  if (file.isImage || mime.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image'
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (OFFICE_EXT.has(ext) || (!ext && OFFICE_MIME.has(mime))) return 'office'
  if (mime.startsWith('audio/') || AUDIO_EXT.has(ext)) return 'audio'
  if (mime.startsWith('video/') || VIDEO_EXT.has(ext)) return 'video'
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml' || TEXT_EXT.has(ext)) return 'text'
  return 'other'
}

function withQuery(url: string, key: string): string {
  return url + (url.includes('?') ? '&' : '?') + key + '=1'
}

function fileHref(file: Attachment): string {
  return file.kind === 'link' ? file.url : asset(file.url)
}

function inlineHref(file: Attachment): string {
  if (file.kind === 'link') return file.url
  return withQuery(asset(file.url), 'inline')
}

function downloadHref(file: Attachment): string {
  return withQuery(asset(file.url), 'download')
}

/** Server-rendered PDF copy of an office document (.docx, .xlsx, .pptx and similar). */
export function officePreviewHref(file: Attachment): string {
  return asset('files/' + encodeURIComponent(file.id) + '/preview.pdf')
}

/** The dedicated full-page document viewer. Links keep their own address. */
export function viewerPageHref(file: Attachment): string {
  if (file.kind === 'link' || file.external) return file.kind === 'link' ? file.url : asset(file.url)
  return href('view/attachment/' + encodeURIComponent(file.id))
}

function currentTheme(): string {
  const el = document.querySelector('.board-page[data-theme], .app[data-theme], .doc-page[data-theme]')
  return el?.getAttribute('data-theme') || 'default'
}

function currentThemeDark(): string | undefined {
  const el = document.querySelector('.board-page[data-theme], .app[data-theme], .doc-page[data-theme]')
  return el?.getAttribute('data-theme-dark') || undefined
}

function sizeLabel(size: number | null): string {
  if (!size) return ''
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return Math.max(1, Math.round(size / 1024)) + ' KB'
  return (size / (1024 * 1024)).toFixed(1) + ' MB'
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.slice(0, 2000)
}

function TextPreview({ file }: { file: Attachment }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let gone = false
    setText(null)
    setError('')
    fetch(inlineHref(file), nativeFetchInit())
      .then(async (res) => {
        if (!res.ok) throw new Error('Could not load this file')
        const body = await res.text()
        if (!gone) setText(body.length > 1_500_000 ? body.slice(0, 1_500_000) + '\n\n[Preview shortened]' : body)
      })
      .catch((err) => {
        if (!gone) setError(messageOf(err))
      })
    return () => {
      gone = true
    }
  }, [file.id, file.url])
  if (error) return <p className="banner bad">{error}</p>
  if (text == null) return <p className="muted">Loading…</p>
  const ext = extOf(file.name)
  if (ext === 'csv' || (file.mimeType || '').includes('csv')) {
    const rows = parseCsv(text)
    const head = rows[0] ?? []
    return (
      <div className="viewer-scroll">
        <table className="viewer-csv">
          <thead>
            <tr>{head.map((cell, i) => <th key={i}>{cell}</th>)}</tr>
          </thead>
          <tbody>
            {rows.slice(1).map((row, r) => (
              <tr key={r}>{row.map((cell, i) => <td key={i}>{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  if (ext === 'md' || ext === 'markdown') {
    return <div className="viewer-scroll md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text, []) }} />
  }
  let shown = text
  if (ext === 'json' || (file.mimeType || '').includes('json')) {
    try {
      shown = JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      shown = text
    }
  }
  return <pre className="viewer-scroll viewer-pre">{shown}</pre>
}

function OfficePreview({ file }: { file: Attachment }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [message, setMessage] = useState('')
  const src = officePreviewHref(file)
  useEffect(() => {
    let gone = false
    setState('loading')
    setMessage('')
    fetch(src, nativeFetchInit())
      .then(async (res) => {
        if (gone) return
        if (res.ok && (res.headers.get('content-type') || '').includes('application/pdf')) {
          setState('ready')
          return
        }
        let text = 'This document could not be converted for preview.'
        try {
          const data = (await res.json()) as { message?: string }
          if (data?.message) text = data.message
        } catch {
          /* not json */
        }
        setMessage(text)
        setState('failed')
      })
      .catch((err) => {
        if (!gone) {
          setMessage(messageOf(err))
          setState('failed')
        }
      })
    return () => {
      gone = true
    }
  }, [src])
  if (state === 'loading') return <p className="muted viewer-loading">Preparing the document preview…</p>
  if (state === 'failed') {
    return (
      <div className="viewer-fallback">
        <p className="viewer-fallback-name">{file.name}</p>
        <p className="muted">{message}{sizeLabel(file.size) ? ' · ' + sizeLabel(file.size) : ''}</p>
        <div className="row">
          <a className="ghost" href={downloadHref(file)} download={file.name}>Download</a>
        </div>
      </div>
    )
  }
  return <iframe className="viewer-frame" src={src} title={file.name} />
}

export function ViewerContent({ file, kind }: { file: Attachment; kind: ViewerKind }) {
  return (
    <>
      {kind === 'image' && <img className="viewer-image" src={file.kind === 'link' ? file.url : inlineHref(file)} alt={file.name} />}
      {kind === 'pdf' && file.kind === 'file' && <iframe className="viewer-frame" src={inlineHref(file)} title={file.name} />}
      {kind === 'pdf' && file.kind === 'link' && <Fallback file={file} />}
      {kind === 'office' && <OfficePreview file={file} />}
      {kind === 'text' && <TextPreview file={file} />}
      {kind === 'audio' && <audio className="viewer-media" controls src={inlineHref(file)} />}
      {kind === 'video' && <video className="viewer-media" controls src={inlineHref(file)} />}
      {kind === 'other' && <Fallback file={file} />}
    </>
  )
}

const ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, 3]

export function ZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (z: number) => void }) {
  const down = [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001) ?? ZOOM_STEPS[0]
  const up = ZOOM_STEPS.find((z) => z > zoom + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  return (
    <span className="viewer-zoom" role="group" aria-label="Zoom">
      <button type="button" className="ghost" onClick={() => onZoom(down)} disabled={zoom <= ZOOM_STEPS[0]} aria-label="Zoom out">−</button>
      <button type="button" className="ghost viewer-zoom-level" onClick={() => onZoom(1)} aria-label="Reset zoom">{Math.round(zoom * 100)}%</button>
      <button type="button" className="ghost" onClick={() => onZoom(up)} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} aria-label="Zoom in">+</button>
    </span>
  )
}

export function zoomable(kind: ViewerKind): boolean {
  return kind === 'image' || kind === 'text'
}

function Fallback({ file }: { file: Attachment }) {
  const link = file.kind === 'link'
  return (
    <div className="viewer-fallback">
      <p className="viewer-fallback-name">{file.name}</p>
      <p className="muted">
        {link ? 'This is a link. It opens in a new tab.' : 'This file type cannot be previewed inside the card.'}
        {file.mimeType ? ' · ' + file.mimeType : ''}
        {sizeLabel(file.size) ? ' · ' + sizeLabel(file.size) : ''}
      </p>
      {link && <p className="viewer-url">{file.url}</p>}
      <div className="row">
        <a className="ghost" href={link ? file.url : viewerPageHref(file)} target="_blank" rel="noopener noreferrer">Open in new tab</a>
        {!link && <a className="ghost" href={downloadHref(file)} download={file.name}>Download</a>}
      </div>
    </div>
  )
}

export function AttachmentViewer({
  files,
  index,
  onIndex,
  onClose,
}: {
  files: Attachment[]
  index: number
  onIndex: (next: number) => void
  onClose: () => void
}) {
  const file = files[index]
  const kind = useMemo(() => (file ? viewerKind(file) : 'other'), [file])
  const [popped, setPopped] = useState(false)
  if (!file) return null
  const many = files.length > 1
  const uploaded = file.kind === 'file' && !file.external
  const openHref = viewerPageHref(file)
  return (
    <section className="attach-viewer" aria-label={'Viewer: ' + file.name}>
      <header className="attach-viewer-head">
        <strong className="attach-viewer-title" title={file.name}>{file.name}</strong>
        {many && (
          <span className="attach-viewer-nav">
            <button type="button" className="ghost" onClick={() => onIndex((index - 1 + files.length) % files.length)} aria-label="Previous attachment">Prev</button>
            <span className="muted">{index + 1} / {files.length}</span>
            <button type="button" className="ghost" onClick={() => onIndex((index + 1) % files.length)} aria-label="Next attachment">Next</button>
          </span>
        )}
        <button type="button" className="ghost viewer-popout-btn" onClick={() => setPopped(true)} aria-label="Pop out viewer over the whole screen">Pop out</button>
        <a className="ghost" href={openHref} target="_blank" rel="noopener noreferrer">Open in new tab</a>
        {uploaded && <a className="ghost" href={downloadHref(file)} download={file.name}>Download</a>}
        <button type="button" className="ghost" onClick={onClose}>Close</button>
      </header>
      <div className="attach-viewer-body">
        <ViewerContent file={file} kind={kind} />
      </div>
      {popped && <ViewerPopout files={files} index={index} onIndex={onIndex} onClose={() => setPopped(false)} />}
    </section>
  )
}

/** Full-screen viewer drawn on document.body, above the card modal and the rest of the page. */
export function ViewerPopout({
  files,
  index,
  onIndex,
  onClose,
}: {
  files: Attachment[]
  index: number
  onIndex: (next: number) => void
  onClose: () => void
}) {
  const file = files[index]
  const kind = useMemo(() => (file ? viewerKind(file) : 'other'), [file])
  const [zoom, setZoom] = useState(1)
  const [theme] = useState(currentTheme)
  const closeButton = useRef<HTMLButtonElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    setZoom(1)
  }, [file?.id])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButton.current?.focus()
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = previous
    }
  }, [])
  if (!file) return null
  const many = files.length > 1
  const uploaded = file.kind === 'file' && !file.external
  return createPortal(
    <div
      className="viewer-popout"
      data-theme={theme}
      data-theme-dark={theme === 'custom' ? currentThemeDark() : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={'Full screen viewer: ' + file.name}
      onMouseDown={(event) => {
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="viewer-popout-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="viewer-popout-head">
          <strong className="attach-viewer-title" title={file.name}>{file.name}</strong>
          {sizeLabel(file.size) && <span className="muted viewer-popout-size">{sizeLabel(file.size)}</span>}
          {many && (
            <span className="attach-viewer-nav">
              <button type="button" className="ghost" onClick={() => onIndex((index - 1 + files.length) % files.length)} aria-label="Previous attachment">Prev</button>
              <span className="muted">{index + 1} / {files.length}</span>
              <button type="button" className="ghost" onClick={() => onIndex((index + 1) % files.length)} aria-label="Next attachment">Next</button>
            </span>
          )}
          {zoomable(kind) && <ZoomControls zoom={zoom} onZoom={setZoom} />}
          <a className="ghost" href={viewerPageHref(file)} target="_blank" rel="noopener noreferrer">Open in new tab</a>
          {uploaded && <a className="ghost" href={downloadHref(file)} download={file.name}>Download</a>}
          <button type="button" className="ghost viewer-popout-close" ref={closeButton} onClick={onClose}>Close</button>
        </header>
        <div className="viewer-popout-body attach-viewer-body">
          <div className="viewer-zoom-stage" style={zoom !== 1 ? { zoom } : undefined}>
            <ViewerContent file={file} kind={kind} />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export { downloadHref as attachmentDownloadHref, sizeLabel as attachmentSizeLabel }

/** Find the attachment a markdown link points at, if any. */
export function attachmentForHref(files: Attachment[], href: string): Attachment | null {
  for (const file of files) {
    if (file.kind === 'file' && href.includes('/files/' + file.id + '/')) return file
    if (file.kind === 'link' && file.url && href === file.url) return file
  }
  return null
}
