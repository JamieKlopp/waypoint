import { useCallback, useEffect, useState } from 'react'
import type { AuditLogEntry, Member } from '../shared/types'
import { api } from './api'
import { DiffPreview } from './approvalsDrawer'
import { ago } from './format'
import { Dialog, messageOf } from './ui'

interface BoardOption {
  id: string
  title: string
}

export function AuditLogPanel({
  boardId,
  members,
  boards = [],
}: {
  boardId?: string
  members: Array<Pick<Member, 'id' | 'displayName' | 'memberType'>>
  boards?: BoardOption[]
}) {
  const [actorType, setActorType] = useState<'all' | 'human' | 'agent'>('all')
  const [memberId, setMemberId] = useState('')
  const [actionType, setActionType] = useState('')
  const [selectedBoardId, setSelectedBoardId] = useState(boardId ?? '')
  const [q, setQ] = useState('')
  const [entries, setEntries] = useState<AuditLogEntry[]>([])
  const [total, setTotal] = useState(0)
  const [actionTypes, setActionTypes] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedId, setExpandedId] = useState<number | null>(null)

  const effectiveBoardId = boardId ?? selectedBoardId

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      params.set('actor_type', actorType)
      params.set('limit', '100')
      if (memberId) params.set('member_id', memberId)
      if (actionType) params.set('action_type', actionType)
      if (effectiveBoardId) params.set('board_id', effectiveBoardId)
      if (q.trim()) params.set('q', q.trim())
      const res = await api<{ entries: AuditLogEntry[]; total: number; actionTypes: string[] }>(
        `api/audit-log?${params.toString()}`,
      )
      setEntries(res.entries ?? [])
      setTotal(res.total ?? 0)
      setActionTypes(res.actionTypes ?? [])
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoading(false)
    }
  }, [actorType, memberId, actionType, effectiveBoardId, q])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="audit-panel">
      <div className="audit-filters">
        <div className="audit-actor-toggle" role="group" aria-label="Filter by actor type">
          {(
            [
              ['all', 'All'],
              ['human', 'Humans'],
              ['agent', 'AI Agents'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={actorType === key ? 'primary' : 'ghost'}
              onClick={() => setActorType(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <select aria-label="Filter by member or agent" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
          <option value="">Any member / agent</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}{m.memberType === 'agent' ? ' (Agent)' : ''}
            </option>
          ))}
        </select>

        <select aria-label="Filter by action type" value={actionType} onChange={(e) => setActionType(e.target.value)}>
          <option value="">Any action</option>
          {actionTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        {!boardId && boards.length > 0 && (
          <select aria-label="Filter by board" value={selectedBoardId} onChange={(e) => setSelectedBoardId(e.target.value)}>
            <option value="">All boards</option>
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        )}

        <input
          className="audit-search"
          aria-label="Search audit log"
          placeholder="Search summary or actor…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>

      {error && <p className="err">{error}</p>}
      <p className="muted audit-count">
        {loading ? 'Loading audit trail…' : `Showing ${entries.length} of ${total} event${total === 1 ? '' : 's'}`}
      </p>

      {!loading && entries.length === 0 && <p className="muted">No audit events match your filters.</p>}

      <div className="audit-list">
        {entries.map((e) => {
          const hasDiff = Boolean(e.before || e.after)
          const expanded = expandedId === e.id
          return (
            <div key={e.id} className="audit-row">
              <div className="audit-row-main">
                <div className="audit-row-meta">
                  <strong className="audit-actor">{e.actorName}</strong>
                  {e.actorType === 'agent' && <span className="agent-pill">AGENT</span>}
                  {e.approverName && (
                    <span className="audit-approver">Reviewed by {e.approverName}</span>
                  )}
                  <span className="audit-action-pill">{e.actionType}</span>
                  {!boardId && e.boardTitle && <span className="muted audit-board">{e.boardTitle}</span>}
                  <time className="muted audit-time" dateTime={e.createdAt} title={new Date(e.createdAt).toLocaleString()}>
                    {ago(e.createdAt)}
                  </time>
                </div>
                <div className="audit-row-summary">
                  <span>{e.summary}</span>
                  {hasDiff && (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => setExpandedId(expanded ? null : e.id)}
                    >
                      {expanded ? 'Hide diff' : 'View diff'}
                    </button>
                  )}
                </div>
              </div>
              {expanded && hasDiff && (
                <div className="audit-row-diff">
                  <DiffPreview before={e.before} after={e.after} />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function BoardAuditLogModal({
  boardId,
  members,
  onClose,
}: {
  boardId: string
  members: Array<Pick<Member, 'id' | 'displayName' | 'memberType'>>
  onClose: () => void
}) {
  return (
    <Dialog title="Board Audit Log" onClose={onClose} wide>
      <AuditLogPanel boardId={boardId} members={members} />
    </Dialog>
  )
}
