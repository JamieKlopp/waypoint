import { useEffect, useRef, useState } from 'react'
import { api, href } from './api'
import { shareOrigin } from './serverUrl'
import { messageOf } from './ui'

interface EmbedInfo {
  enabled: boolean
  token: string | null
  path: string | null
}

/** Board settings section for board admins: make, copy, rotate or revoke the read-only Miro embed link. */
export function MiroEmbedSection({ boardId, canAdmin }: { boardId: string; canAdmin: boolean }) {
  const [info, setInfo] = useState<EmbedInfo | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [busy, setBusy] = useState(false)
  const linkRef = useRef<HTMLInputElement>(null)
  const snippetRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!canAdmin) return
    api<EmbedInfo>(`api/boards/${boardId}/embed`).then(setInfo).catch((err) => setError(messageOf(err)))
  }, [boardId, canAdmin])
  if (!canAdmin) return null

  const url = info?.path ? `${shareOrigin() || location.origin}${href(info.path)}` : ''
  const snippet = url ? `<iframe src="${url}" width="1200" height="750" frameborder="0" allowfullscreen></iframe>` : ''

  async function run(method: 'POST' | 'DELETE', suffix = '') {
    setBusy(true)
    setError('')
    setCopied('')
    try {
      setInfo(await api<EmbedInfo>(`api/boards/${boardId}/embed${suffix}`, { method }))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function copy(kind: 'link' | 'snippet', text: string) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const el = kind === 'link' ? linkRef.current : snippetRef.current
      el?.select()
      document.execCommand('copy')
    }
    setCopied(kind)
  }

  return (
    <div className="side-block miro-embed">
      <strong>Miro embed</strong>
      <p className="muted">
        Show this board inside a Miro board. Anyone who has the link can look at this one board, read only, without the site password. They cannot change anything or open any other board.
      </p>
      {!info?.enabled && (
        <button type="button" className="primary" disabled={busy || !info} onClick={() => void run('POST')}>
          Create embed link
        </button>
      )}
      {info?.enabled && (
        <>
          <label className="field">
            <span className="field-label">Embed link</span>
            <input ref={linkRef} readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <label className="field">
            <span className="field-label">Paste this into Miro: Embed → iFrame code</span>
            <textarea ref={snippetRef} readOnly rows={3} value={snippet} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <div className="row">
            <button type="button" className="primary" onClick={() => void copy('link', url)}>
              {copied === 'link' ? 'Copied' : 'Copy link'}
            </button>
            <button type="button" onClick={() => void copy('snippet', snippet)}>
              {copied === 'snippet' ? 'Copied' : 'Copy iframe code'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Rotate the link? The old link stops working at once, and you will need to paste the new one into Miro.')) void run('POST', '/rotate')
              }}
            >
              Rotate link
            </button>
            <button
              type="button"
              className="danger-btn"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Revoke the link? Anything embedded with it stops working.')) void run('DELETE')
              }}
            >
              Revoke link
            </button>
          </div>
        </>
      )}
      {error && <p className="banner bad">{error}</p>}
    </div>
  )
}
