import type { BoardSnapshot, CardDetail } from '../shared/types'
import { api } from './api'
import { useStore } from './store'
import { messageOf } from './ui'

/**
 * Optimistic checklist toggles.
 *
 * Clicking a checklist checkbox flips it in local state immediately; the PATCH runs in the
 * background. Requests for the same item are sent one at a time, in click order, and only the
 * newest click decides what happens when a response lands, so a slow earlier response can never
 * overwrite a newer toggle. If the newest request fails, the item goes back to the last state the
 * server confirmed and an error toast is shown.
 */
interface Pending {
  cardId: string
  seq: number
  /** Latest state the user asked for. */
  desired: boolean
  /** Last state the server confirmed (or the state before the first click). */
  confirmed: boolean
  running: boolean
}

const pending = new Map<string, Pending>()
/**
 * Bumped on every click and every rollback. A card/board load that started before the latest
 * change must not paint older checked states over what the user sees now.
 */
let epoch = 0
const touchedCards = new Set<string>()

export function checkToggleEpoch(): number {
  return epoch
}
/** Re-apply in-flight optimistic states on top of a freshly loaded card. */
function overlayPendingChecks(card: CardDetail): CardDetail {
  if (pending.size === 0) return card
  let changed = false
  const checklists = card.checklists.map((list) => {
    let listChanged = false
    const items = list.items.map((item) => {
      const entry = pending.get(item.id)
      if (!entry || entry.cardId !== card.id || item.checked === entry.desired) return item
      listChanged = true
      return { ...item, checked: entry.desired }
    })
    if (!listChanged) return list
    changed = true
    return { ...list, items }
  })
  return changed ? { ...card, checklists } : card
}

/**
 * Keep optimistic board badge counts while toggles are in flight. The server snapshot may or may
 * not include an in-flight change yet, so the count already shown (which reflects the clicks) wins
 * until everything settles and a final refresh loads the authoritative counts.
 */
function overlayPendingBoardCounts(incoming: BoardSnapshot, current: BoardSnapshot | null): BoardSnapshot {
  if (pending.size === 0 || !current || current.board.id !== incoming.board.id) return incoming
  const held = new Set<string>()
  for (const entry of pending.values()) held.add(entry.cardId)
  return {
    ...incoming,
    cards: incoming.cards.map((card) => {
      if (!held.has(card.id)) return card
      const shown = current.cards.find((candidate) => candidate.id === card.id)
      if (!shown || shown.counts.checkItemsChecked === card.counts.checkItemsChecked) return card
      const clamped = Math.max(0, Math.min(card.counts.checkItems, shown.counts.checkItemsChecked))
      return { ...card, counts: { ...card.counts, checkItemsChecked: clamped } }
    }),
  }
}

/** Merge a freshly loaded card with optimistic checklist state. */
export function reconcileLoadedCard(loaded: CardDetail, current: CardDetail | null, epochAtStart: number): CardDetail {
  const merged = overlayPendingChecks(loaded)
  if (epochAtStart === epoch || !current || current.id !== loaded.id || !touchedCards.has(loaded.id)) return merged
  // Something was toggled after this load began: keep the checked states currently on screen.
  const shown = new Map<string, boolean>()
  for (const list of current.checklists) for (const item of list.items) shown.set(item.id, item.checked)
  return {
    ...merged,
    checklists: merged.checklists.map((list) => ({
      ...list,
      items: list.items.map((item) => {
        const value = shown.get(item.id)
        return value === undefined || value === item.checked ? item : { ...item, checked: value }
      }),
    })),
  }
}

/** Merge a freshly loaded board with optimistic checklist badge counts. */
export function reconcileLoadedBoard(incoming: BoardSnapshot, current: BoardSnapshot | null, epochAtStart: number): BoardSnapshot {
  const merged = overlayPendingBoardCounts(incoming, current)
  if (epochAtStart === epoch || !current || current.board.id !== incoming.board.id) return merged
  return {
    ...merged,
    cards: merged.cards.map((card) => {
      if (!touchedCards.has(card.id)) return card
      const shown = current.cards.find((candidate) => candidate.id === card.id)
      if (!shown || shown.counts.checkItemsChecked === card.counts.checkItemsChecked) return card
      const clamped = Math.max(0, Math.min(card.counts.checkItems, shown.counts.checkItemsChecked))
      return { ...card, counts: { ...card.counts, checkItemsChecked: clamped } }
    }),
  }
}

function showChecked(cardId: string, itemId: string, checked: boolean) {
  useStore.getState().applyCheckItemState(cardId, itemId, checked)
}

async function pump(itemId: string, refresh: () => Promise<void>, onError: (text: string) => void) {
  const entry = pending.get(itemId)
  if (!entry || entry.running) return
  entry.running = true
  try {
    while (entry.desired !== entry.confirmed) {
      const seq = entry.seq
      const value = entry.desired
      try {
        await api('api/check-items/' + itemId, { method: 'PATCH', body: JSON.stringify({ checked: value }) })
        entry.confirmed = value
      } catch (err) {
        if (entry.seq === seq) {
          // The newest request failed: roll back to the last state the server confirmed.
          entry.desired = entry.confirmed
          epoch += 1
          showChecked(entry.cardId, itemId, entry.confirmed)
          onError('Could not save the checkbox change, so it was put back. ' + messageOf(err))
          break
        }
        // A newer click happened meanwhile; loop and send that state instead.
      }
    }
  } finally {
    entry.running = false
    if (entry.desired === entry.confirmed) {
      pending.delete(itemId)
      if (pending.size === 0) {
        void refresh().catch(() => {})
      }
    }
  }
}

/** Flip a checklist item right away, then save it in the background. */
export function toggleCheckItem(cardId: string, itemId: string, next: boolean, refresh: () => Promise<void>, onError: (text: string) => void) {
  let entry = pending.get(itemId)
  if (!entry) {
    entry = { cardId, seq: 0, desired: !next, confirmed: !next, running: false }
    pending.set(itemId, entry)
  }
  entry.seq += 1
  epoch += 1
  touchedCards.add(cardId)
  entry.desired = next
  showChecked(cardId, itemId, next)
  void pump(itemId, refresh, onError)
}
