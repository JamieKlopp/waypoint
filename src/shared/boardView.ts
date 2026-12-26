import type { CardSummary, Label } from './types'
import { dueState, type DueState } from './due'

export type CardSort = 'position' | 'due' | 'title' | 'label'

export interface BoardFilters {
  q: string
  member: string
  due: '' | DueState
  files: boolean
  labels: string[]
}

export function cardMatches(card: CardSummary, filters: BoardFilters, now = Date.now(), soonMs = 86_400_000): boolean {
  if (filters.q && !card.title.toLowerCase().includes(filters.q.toLowerCase())) return false
  if (filters.member && !card.memberIds.includes(filters.member)) return false
  if (filters.due && dueState(card.dueAt, card.dueComplete, now, soonMs) !== filters.due) return false
  if (filters.files && card.counts.attachments === 0) return false
  if (filters.labels.length && !filters.labels.every((id) => card.labelIds.includes(id))) return false
  return true
}

export function sortCards(cards: CardSummary[], mode: CardSort, labels: Label[]): CardSummary[] {
  if (mode === 'position') return cards
  const labelName = new Map(labels.map((label) => [label.id, (label.name || label.color).toLowerCase()]))
  const copy = [...cards]
  copy.sort((a, b) => {
    if (mode === 'title') return a.title.localeCompare(b.title) || a.number - b.number
    if (mode === 'due') {
      const ad = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY
      const bd = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY
      return ad - bd || a.number - b.number
    }
    const an = a.labelIds.map((id) => labelName.get(id) || '').sort()[0] || '\uffff'
    const bn = b.labelIds.map((id) => labelName.get(id) || '').sort()[0] || '\uffff'
    return an.localeCompare(bn) || a.title.localeCompare(b.title)
  })
  return copy
}
