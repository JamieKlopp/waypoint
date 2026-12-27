import type { BoardSnapshot, CardSummary, CustomFieldDef, CustomFieldValue, Member } from '../shared/types'
import { viewPresetLabels } from '../shared/viewPresets'
import { dueOf, formatWhen } from './format'
import { memberById } from './ui'

function renderCustomCell(field: CustomFieldDef, value: CustomFieldValue | undefined) {
  if (value === undefined || value === null || value === '') return ''
  if (field.fieldType === 'checkbox') return value ? '✓' : ''
  if (field.fieldType === 'url' && typeof value === 'string') {
    return (
      <a href={value} target="_blank" rel="noreferrer" className="linkish">
        {value.replace(/^https?:\/\//i, '').slice(0, 32)}
      </a>
    )
  }
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

function summarizeCustomColumn(field: CustomFieldDef, cards: CardSummary[]): string {
  if (cards.length === 0) return ''
  if (field.fieldType === 'number') {
    const nums: number[] = []
    for (const c of cards) {
      const v = c.customValues?.[field.id]
      if (typeof v === 'number' && Number.isFinite(v)) nums.push(v)
      else if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) nums.push(Number(v))
    }
    if (nums.length === 0) return '—'
    const sum = nums.reduce((a, b) => a + b, 0)
    const avg = sum / nums.length
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
    return `SUM ${fmt(sum)} · AVG ${fmt(avg)}`
  }
  if (field.fieldType === 'checkbox') {
    let checked = 0
    for (const c of cards) {
      if (c.customValues?.[field.id] === true) checked++
    }
    const pct = Math.round((checked / cards.length) * 100)
    return `COUNT ${checked}/${cards.length} (${pct}%)`
  }
  let filled = 0
  for (const c of cards) {
    const v = c.customValues?.[field.id]
    if (v !== undefined && v !== null && v !== '' && (!Array.isArray(v) || v.length > 0)) filled++
  }
  return `COUNT ${filled}`
}

export function TableView({
  snapshot,
  members,
  onOpen,
  filterCard,
}: {
  snapshot: BoardSnapshot
  members: Member[]
  onOpen: (cardId: string) => void
  filterCard?: (card: CardSummary) => boolean
}) {
  const lists = new Map(snapshot.lists.map((list) => [list.id, list.title]))
  const labels = new Map(snapshot.labels.map((label) => [label.id, label.name || label.color]))
  const cards = snapshot.cards.filter((card) => !card.archivedAt && (!filterCard || filterCard(card)))
  const customFields = snapshot.customFields ?? []
  const preset = viewPresetLabels(snapshot.board.viewPreset)

  const completePct =
    cards.length > 0
      ? Math.round(
          cards.reduce((sum, c) => sum + (c.dueComplete ? 100 : Math.max(0, Math.min(100, c.percentComplete ?? 0))), 0) /
            cards.length,
        )
      : 0

  return (
    <div className="table-wrap">
      <table className="board-table">
        <thead>
          <tr>
            <th>{preset.cardSingular}</th>
            <th>{preset.listSingular}</th>
            <th>People</th>
            <th>Labels</th>
            <th>Start</th>
            <th>Due</th>
            {customFields.map((cf) => (
              <th key={cf.id}>{cf.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cards.map((card) => (
            <tr key={card.id}>
              <td>
                <button type="button" className="linkish" onClick={() => onOpen(card.id)}>
                  {card.title}
                </button>
              </td>
              <td>{lists.get(card.listId) || ''}</td>
              <td>{card.memberIds.map((id) => memberById(members, id)?.displayName).filter(Boolean).join(', ')}</td>
              <td>{card.labelIds.map((id) => labels.get(id)).filter(Boolean).join(', ')}</td>
              <td>{card.startAt ? formatWhen(card.startAt, false) : ''}</td>
              <td>{card.dueAt ? formatWhen(card.dueAt, false) + (dueOf(card.dueAt, card.dueComplete) === 'complete' ? ' · done' : '') : ''}</td>
              {customFields.map((cf) => (
                <td key={cf.id}>{renderCustomCell(cf, card.customValues?.[cf.id])}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {cards.length > 0 && (
          <tfoot className="table-rollup-foot">
            <tr>
              <td>COUNT {cards.length}</td>
              <td />
              <td />
              <td />
              <td />
              <td>{completePct}% COMPLETE</td>
              {customFields.map((cf) => (
                <td key={cf.id}>{summarizeCustomColumn(cf, cards)}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
      {cards.length === 0 && <p className="empty">No open {preset.cardPlural.toLowerCase()}.</p>}
    </div>
  )
}
