import type { BoardSnapshot, CustomFieldDef, CustomFieldValue, Member } from '../shared/types'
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

export function TableView({
  snapshot,
  members,
  onOpen,
}: {
  snapshot: BoardSnapshot
  members: Member[]
  onOpen: (cardId: string) => void
}) {
  const lists = new Map(snapshot.lists.map((list) => [list.id, list.title]))
  const labels = new Map(snapshot.labels.map((label) => [label.id, label.name || label.color]))
  const cards = snapshot.cards.filter((card) => !card.archivedAt)
  const customFields = snapshot.customFields ?? []
  const preset = viewPresetLabels(snapshot.board.viewPreset)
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
      </table>
      {cards.length === 0 && <p className="empty">No open {preset.cardPlural.toLowerCase()}.</p>}
    </div>
  )
}
