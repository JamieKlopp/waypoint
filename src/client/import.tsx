import { useState } from 'react'
import type { ImportPreview, ImportResult, Visibility } from '../shared/types'
import { api } from './api'
import { boardPath, go } from './route'
import { useStore } from './store'
import { messageOf } from './ui'

export function ImportPage() {
  const members = useStore((s) => s.session?.members ?? [])
  const admin = useStore((s) => s.session?.me?.role === 'admin')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [raw, setRaw] = useState<unknown>(null)
  const [title, setTitle] = useState('')
  const [visibility, setVisibility] = useState<Visibility>('workspace')
  const [map, setMap] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)

  async function readFile(file: File) {
    setError('')
    setResult(null)
    setPreview(null)
    try {
      const parsed = JSON.parse(await file.text()) as unknown
      const next = await api<ImportPreview>('api/import/preview', { method: 'POST', body: JSON.stringify(parsed) })
      setRaw(parsed)
      setPreview(next)
      setTitle(next.boardName)
      setVisibility(next.suggestedVisibility)
      const initial: Record<string, string> = {}
      for (const person of next.members) initial[person.sourceId] = person.suggestedMemberId ?? 'create'
      setMap(initial)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  async function commit() {
    if (!raw || !preview) return
    setBusy(true)
    setError('')
    try {
      const created = await api<ImportResult>('api/import', {
        method: 'POST',
        body: JSON.stringify({ export: raw, title, visibility, members: map }),
      })
      setResult(created)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="import-page">
      <h1 className="board-title">Import a board</h1>
      <p className="muted">
        Bring in a JSON board export: lists, cards, checklists, comments, due dates, labels, and attachment links.
        File bytes are not in the export, so those attachments stay as links and covers are not rebuilt.
      </p>
      {!admin && <p className="banner">A workspace admin should run the import so new people can be created.</p>}
      <label className="ghost" style={{ display: 'inline-block', width: 'fit-content' }}>
        Choose a JSON file
        <input
          hidden
          type="file"
          accept="application/json,.json"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void readFile(file)
          }}
        />
      </label>
      {error && <p className="banner bad">{error}</p>}
      {preview && !result && (
        <div className="stack" style={{ marginTop: 16 }}>
          <p>
            {preview.lists} lists, {preview.cards} cards, {preview.checklists} checklists, {preview.comments} comments, {preview.attachments} attachments, {preview.labels} labels.
            {preview.archivedLists + preview.archivedCards > 0 ? ` ${preview.archivedCards} cards and ${preview.archivedLists} lists are archived.` : ''}
          </p>
          {preview.previouslyImported && (
            <p className="banner">This export was imported before as “{preview.previouslyImported.title}”. Importing again creates another copy.</p>
          )}
          {preview.warnings.map((warning) => (
            <p key={warning} className="banner">{warning}</p>
          ))}
          <label className="field">
            <span className="field-label">Board title</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Visibility</span>
            <select value={visibility} onChange={(event) => setVisibility(event.target.value as Visibility)}>
              <option value="workspace">Everyone in the workspace</option>
              <option value="private">Only people on the board</option>
            </select>
          </label>
          {preview.members.length > 0 && (
            <div className="stack">
              <strong>People in the export</strong>
              {preview.members.map((person) => (
                <label key={person.sourceId} className="split">
                  <span>{person.fullName || person.username}</span>
                  <select
                    aria-label={`Map ${person.fullName || person.username}`}
                    value={map[person.sourceId] ?? 'create'}
                    onChange={(event) => setMap({ ...map, [person.sourceId]: event.target.value })}
                  >
                    <option value="create">Create @{person.username || 'member'}</option>
                    <option value="skip">Skip</option>
                    {members.filter((member) => !member.deactivated).map((member) => (
                      <option key={member.id} value={member.id}>{member.displayName}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
          <button type="button" className="primary" disabled={busy || !title.trim()} onClick={() => void commit()}>
            {busy ? 'Importing…' : 'Import board'}
          </button>
        </div>
      )}
      {result && (
        <div className="stack" style={{ marginTop: 16 }}>
          <p>Imported “{result.title}” with {result.counts.cards} cards and {result.counts.lists} lists.</p>
          {result.warnings.map((warning) => (
            <p key={warning} className="banner">{warning}</p>
          ))}
          <button type="button" className="primary" onClick={() => go(boardPath(result.boardId))}>
            Open the board
          </button>
        </div>
      )}
    </div>
  )
}
