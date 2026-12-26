import { useEffect, useState } from 'react'
import { api } from './api'
import { boardPath, go } from './route'
import { messageOf } from './ui'

interface Project {
  key: string
  name: string
}

export function JiraPage() {
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [projects, setProjects] = useState<Project[]>([])
  const [projectKey, setProjectKey] = useState('')
  const [jql, setJql] = useState('')
  const [title, setTitle] = useState('Imported from Jira')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void api<{ projects: Project[] }>('api/jira/projects')
      .then((data) => setProjects(data.projects))
      .catch((err) => setError(messageOf(err)))
  }, [])

  async function test() {
    setBusy(true)
    setError('')
    try {
      const data = await api<{ displayName: string }>('api/jira/test', { method: 'POST' })
      setStatus(`Connected as ${data.displayName}`)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function importBoard() {
    setBusy(true)
    setError('')
    try {
      const data = await api<{ boardId: string; created: number; updated: number }>('api/jira/import', {
        method: 'POST',
        body: JSON.stringify({ projectKey: projectKey || undefined, jql: jql || undefined, title }),
      })
      setStatus(`Imported ${data.created} new cards, updated ${data.updated}.`)
      go(boardPath(data.boardId))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="search-page">
      <h1 className="board-title">Jira</h1>
      <p className="muted">The connection uses the server’s credentials. They never reach this page.</p>
      {error && <p className="banner bad">{error}</p>}
      {status && <p className="banner">{status}</p>}
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void test()}>Test connection</button>
      </div>
      <label className="field">
        <span className="field-label">Project</span>
        <select aria-label="Jira project" value={projectKey} onChange={(event) => setProjectKey(event.target.value)}>
          <option value="">Choose a project</option>
          {projects.map((project) => (
            <option key={project.key} value={project.key}>{project.key} · {project.name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">JQL, optional</span>
        <input aria-label="JQL" value={jql} onChange={(event) => setJql(event.target.value)} placeholder="project = DEMO ORDER BY created DESC" />
      </label>
      <label className="field">
        <span className="field-label">New board title</span>
        <input aria-label="Import title" value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <button type="button" className="ghost" disabled={busy || (!projectKey && !jql.trim())} onClick={() => void importBoard()}>
        Import into a new board
      </button>
    </div>
  )
}
