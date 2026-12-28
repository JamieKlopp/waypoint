import { useMemo, useState } from 'react'
import type { BoardSnapshot, CardSummary, Member } from '../shared/types'
import {
  buildWorkloadGrid,
  defaultCapacityForUnit,
  shiftIsoByDays,
  startOfIsoWeek,
  type WorkloadCardEntry,
  type WorkloadUnit,
} from '../shared/workload'
import { api } from './api'
import { AgentBadge, Avatar, messageOf } from './ui'

interface Props {
  snapshot: BoardSnapshot
  members: Member[]
  filterCard: (card: CardSummary) => boolean
  onOpen: (cardId: string) => void
  onRefresh: () => Promise<void>
}

export function WorkloadView({ snapshot, members, filterCard, onOpen, onRefresh }: Props) {
  const [weekOffset, setWeekOffset] = useState(0)
  const [weekCount, setWeekCount] = useState(6)
  const [unit, setUnit] = useState<WorkloadUnit>('cards')
  const [capacity, setCapacity] = useState<number>(defaultCapacityForUnit('cards'))
  const [includeCompleted, setIncludeCompleted] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [busyCardId, setBusyCardId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const numericFields = useMemo(
    () => (snapshot.customFields ?? []).filter((f) => f.fieldType === 'number'),
    [snapshot.customFields],
  )

  const activeMembers = useMemo(
    () => members.filter((m) => !m.deactivated).sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [members],
  )

  const startDate = useMemo(() => {
    const base = startOfIsoWeek(new Date())
    return new Date(base.getTime() + weekOffset * 7 * 86_400_000)
  }, [weekOffset])

  const filteredCards = useMemo(
    () => snapshot.cards.filter((c) => !c.archivedAt && filterCard(c)),
    [snapshot.cards, filterCard],
  )

  const grid = useMemo(
    () =>
      buildWorkloadGrid({
        cards: filteredCards,
        lists: snapshot.lists,
        members,
        customFields: snapshot.customFields,
        startDate,
        weekCount,
        unit,
        capacityPerWeek: capacity,
        includeCompleted,
      }),
    [filteredCards, snapshot.lists, members, snapshot.customFields, startDate, weekCount, unit, capacity, includeCompleted],
  )

  const canEdit = snapshot.board.canEdit && !snapshot.board.archivedAt

  function handleUnitChange(nextUnit: WorkloadUnit) {
    setUnit(nextUnit)
    setCapacity(defaultCapacityForUnit(nextUnit))
  }

  async function shiftCardWeek(card: CardSummary, deltaWeeks: number) {
    if (!canEdit) return
    setBusyCardId(card.id)
    setError('')
    setNotice('')
    try {
      const deltaDays = deltaWeeks * 7
      const patch: Record<string, string | null> = {}
      if (card.startAt) patch.startAt = shiftIsoByDays(card.startAt, deltaDays)
      if (card.dueAt) patch.dueAt = shiftIsoByDays(card.dueAt, deltaDays)
      await api(`api/cards/${card.id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      await onRefresh()
      setNotice(`Shifted "${card.title}" by ${deltaWeeks > 0 ? '+1' : '-1'} week.`)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusyCardId(null)
    }
  }

  async function reassignCard(card: CardSummary, currentMemberId: string | null, nextMemberId: string) {
    if (!canEdit) return
    setBusyCardId(card.id)
    setError('')
    setNotice('')
    try {
      const target = nextMemberId || null
      if (currentMemberId && currentMemberId !== target) {
        await api(`api/cards/${card.id}/members/${encodeURIComponent(currentMemberId)}`, { method: 'DELETE' })
      }
      if (target && !card.memberIds.includes(target)) {
        await api(`api/cards/${card.id}/members`, { method: 'POST', body: JSON.stringify({ memberId: target }) })
      }
      await onRefresh()
      const label = target ? activeMembers.find((m) => m.id === target)?.displayName ?? 'member' : 'Unassigned'
      setNotice(`Reassigned "${card.title}" to ${label}.`)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusyCardId(null)
    }
  }

  return (
    <div className="workload-wrap">
      <div className="workload-toolbar">
        <div className="workload-nav">
          <button type="button" className="ghost" onClick={() => setWeekOffset((w) => w - 1)}>
            ← Prev week
          </button>
          <button type="button" className="ghost" onClick={() => setWeekOffset(0)} disabled={weekOffset === 0}>
            Today
          </button>
          <button type="button" className="ghost" onClick={() => setWeekOffset((w) => w + 1)}>
            Next week →
          </button>
          <select
            aria-label="Weeks shown"
            value={weekCount}
            onChange={(e) => setWeekCount(Number(e.target.value))}
          >
            <option value={4}>4 weeks</option>
            <option value={6}>6 weeks</option>
            <option value={8}>8 weeks</option>
          </select>
        </div>

        <div className="workload-controls">
          <label className="workload-field">
            <span>Unit</span>
            <select aria-label="Workload unit" value={unit} onChange={(e) => handleUnitChange(e.target.value)}>
              <option value="cards">Card count</option>
              {numericFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="workload-field">
            <span>Weekly capacity</span>
            <input
              type="number"
              min={1}
              max={1000}
              step={unit === 'cards' ? 1 : 5}
              value={capacity}
              aria-label="Weekly capacity"
              onChange={(e) => {
                const n = Number(e.target.value)
                if (Number.isFinite(n) && n > 0) setCapacity(n)
              }}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={includeCompleted}
              onChange={(e) => setIncludeCompleted(e.target.checked)}
            />
            Include completed
          </label>
        </div>
      </div>

      <div className="workload-summary">
        <span>
          <strong>{grid.totalScheduledCards}</strong> scheduled card{grid.totalScheduledCards === 1 ? '' : 's'}
        </span>
        {grid.unscheduledCards > 0 && (
          <span className="muted">
            {grid.unscheduledCards} unscheduled (no start/due date)
          </span>
        )}
        {grid.overloadedCells > 0 ? (
          <span className="wl-pill wl-pill-over">
            {grid.overloadedCells} overloaded week{grid.overloadedCells === 1 ? '' : 's'}
          </span>
        ) : (
          <span className="wl-pill wl-pill-ok">All assignees within capacity</span>
        )}
      </div>

      {error && <p className="banner bad">{error}</p>}
      {notice && <p className="banner">{notice}</p>}

      <div className="workload-grid-scroll">
        <table className="workload-table">
          <thead>
            <tr>
              <th className="wl-assignee-col">Assignee</th>
              {grid.weeks.map((week) => (
                <th key={week.start} className={week.isCurrent ? 'wl-week-col wl-current' : 'wl-week-col'}>
                  <div>{week.label}</div>
                  {week.isCurrent && <span className="wl-now-tag">This week</span>}
                </th>
              ))}
              <th className="wl-total-col">Total</th>
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((row) => {
              const memberObj = row.memberId ? members.find((m) => m.id === row.memberId) : null
              return (
                <tr key={row.memberId ?? '__unassigned__'}>
                  <td className="wl-assignee-cell">
                    <div className="wl-person">
                      {memberObj ? (
                        <Avatar person={memberObj} size={28} />
                      ) : (
                        <span className="wl-unassigned-dot" aria-hidden="true">—</span>
                      )}
                      <div className="wl-person-meta">
                        <span className="wl-person-name">{row.displayName}{row.memberType === 'agent' && <AgentBadge />}</span>
                        {row.overloadedWeeks > 0 && (
                          <span className="wl-over-note">
                            {row.overloadedWeeks} wk{row.overloadedWeeks === 1 ? '' : 's'} overloaded
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  {row.cells.map((cell) => {
                    const cellKey = `${row.memberId ?? '__unassigned__'}::${cell.weekStart}`
                    const expanded = expandedKey === cellKey
                    const pct = Math.min(100, Math.round(cell.ratio * 100))
                    return (
                      <td
                        key={cell.weekStart}
                        className={`wl-cell wl-status-${cell.status}${expanded ? ' wl-expanded' : ''}`}
                      >
                        <button
                          type="button"
                          className="wl-cell-btn"
                          onClick={() => setExpandedKey(expanded ? null : cellKey)}
                          aria-expanded={expanded}
                        >
                          <div className="wl-cell-top">
                            <span className="wl-load-val">
                              {cell.totalLoad} / {cell.capacity}
                            </span>
                            <span className="wl-unit-mini">{grid.unitLabel}</span>
                          </div>
                          <div className="wl-bar-track" aria-hidden="true">
                            <div className="wl-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                          {cell.cards.length > 0 && (
                            <div className="wl-card-count">
                              {cell.cards.length} card{cell.cards.length === 1 ? '' : 's'}
                            </div>
                          )}
                        </button>

                        {expanded && (
                          <div className="wl-cell-drawer">
                            {cell.cards.length === 0 ? (
                              <p className="muted wl-empty">No cards scheduled this week.</p>
                            ) : (
                              <ul className="wl-card-list">
                                {cell.cards.map((entry: WorkloadCardEntry) => (
                                  <li key={entry.card.id} className="wl-card-item">
                                    <div className="wl-card-head">
                                      <button
                                        type="button"
                                        className="text-btn wl-card-link"
                                        onClick={() => onOpen(entry.card.id)}
                                      >
                                        #{entry.card.number} {entry.card.title}
                                      </button>
                                      <span className="wl-card-load">
                                        {entry.weekLoad} {grid.unitLabel}
                                      </span>
                                    </div>
                                    <div className="wl-card-meta muted">{entry.listTitle}</div>
                                    {canEdit && (
                                      <div className="wl-rebalance">
                                        <select
                                          aria-label={`Reassign ${entry.card.title}`}
                                          value={row.memberId ?? ''}
                                          disabled={busyCardId === entry.card.id}
                                          onChange={(e) => void reassignCard(entry.card, row.memberId, e.target.value)}
                                        >
                                          <option value="">Unassigned</option>
                                          {activeMembers.map((m) => (
                                            <option key={m.id} value={m.id}>
                                              {m.displayName}
                                            </option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          className="ghost wl-shift-btn"
                                          disabled={busyCardId === entry.card.id}
                                          title="Shift card dates earlier by 1 week"
                                          onClick={() => void shiftCardWeek(entry.card, -1)}
                                        >
                                          -1w
                                        </button>
                                        <button
                                          type="button"
                                          className="ghost wl-shift-btn"
                                          disabled={busyCardId === entry.card.id}
                                          title="Shift card dates later by 1 week"
                                          onClick={() => void shiftCardWeek(entry.card, 1)}
                                        >
                                          +1w
                                        </button>
                                      </div>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </td>
                    )
                  })}
                  <td className="wl-total-cell">
                    <strong>{row.totalLoad}</strong>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
