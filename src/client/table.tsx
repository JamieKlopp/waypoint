import type { BoardSnapshot, Member } from '../shared/types'
import { dueOf, formatWhen } from './format'
import { memberById } from './ui'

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
  return (
    <div className="table-wrap">
      <table className="board-table">
        <thead>
          <tr>
            <th>Card</th>
            <th>List</th>
            <th>People</th>
            <th>Labels</th>
            <th>Start</th>
            <th>Due</th>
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
              <td>{card.dueAt ? `${formatWhen(card.dueAt, false)}${dueOf(card.dueAt, card.dueComplete) === 'complete' ? ' · done' : ''}` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cards.length === 0 && <p className="empty">No open cards.</p>}
    </div>
  )
}
