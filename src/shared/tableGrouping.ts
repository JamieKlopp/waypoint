import type { CardSummary, CustomFieldDef, Label, List, Member } from './types'

export type TableGroupByKey = 'none' | 'list' | 'label' | 'assignee' | `field:${string}`

export interface TableRowGroup {
  key: string
  label: string
  color?: string | null
  cards: CardSummary[]
  completePct: number
}

export function computeCompletePct(cards: CardSummary[]): number {
  if (cards.length === 0) return 0
  return Math.round(
    cards.reduce((sum, c) => sum + (c.dueComplete ? 100 : Math.max(0, Math.min(100, c.percentComplete ?? 0))), 0) /
      cards.length,
  )
}

export function summarizeCustomColumn(field: CustomFieldDef, cards: CardSummary[]): string {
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

export function buildTableGroups(
  cards: CardSummary[],
  context: {
    lists: List[]
    labels: Label[]
    members: Member[]
    customFields: CustomFieldDef[]
  },
  groupBy: TableGroupByKey,
): TableRowGroup[] {
  if (groupBy === 'none') {
    return [
      {
        key: 'all',
        label: 'All',
        color: null,
        cards,
        completePct: computeCompletePct(cards),
      },
    ]
  }

  const buckets = new Map<string, { label: string; color?: string | null; cards: CardSummary[] }>()
  const push = (key: string, label: string, color: string | null | undefined, card: CardSummary) => {
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { label, color: color ?? null, cards: [] }
      buckets.set(key, bucket)
    }
    bucket.cards.push(card)
  }

  if (groupBy === 'list') {
    const listMap = new Map(context.lists.map((l) => [l.id, l]))
    for (const l of context.lists) {
      if (!l.archivedAt) buckets.set(l.id, { label: l.title, color: l.color ?? null, cards: [] })
    }
    for (const card of cards) {
      const l = listMap.get(card.listId)
      push(card.listId, l?.title || 'Unknown list', l?.color ?? null, card)
    }
    return [...buckets.entries()]
      .filter(([, b]) => b.cards.length > 0)
      .map(([key, b]) => ({ key, label: b.label, color: b.color, cards: b.cards, completePct: computeCompletePct(b.cards) }))
  }

  if (groupBy === 'label') {
    const labelMap = new Map(context.labels.map((l) => [l.id, l]))
    for (const l of context.labels) {
      buckets.set(l.id, { label: l.name || l.color, color: l.color, cards: [] })
    }
    const unlabeled: CardSummary[] = []
    for (const card of cards) {
      if (card.labelIds.length === 0) {
        unlabeled.push(card)
        continue
      }
      for (const lid of card.labelIds) {
        const l = labelMap.get(lid)
        if (l) push(l.id, l.name || l.color, l.color, card)
      }
    }
    const result: TableRowGroup[] = [...buckets.entries()]
      .filter(([, b]) => b.cards.length > 0)
      .map(([key, b]) => ({ key, label: b.label, color: b.color, cards: b.cards, completePct: computeCompletePct(b.cards) }))
    if (unlabeled.length > 0) {
      result.push({
        key: '__unlabeled__',
        label: 'Unlabeled',
        color: null,
        cards: unlabeled,
        completePct: computeCompletePct(unlabeled),
      })
    }
    return result
  }

  if (groupBy === 'assignee') {
    const memberMap = new Map(context.members.map((m) => [m.id, m]))
    const unassigned: CardSummary[] = []
    for (const card of cards) {
      if (card.memberIds.length === 0) {
        unassigned.push(card)
        continue
      }
      for (const mid of card.memberIds) {
        const m = memberMap.get(mid)
        push(mid, m?.displayName || 'Unknown', m?.color ?? null, card)
      }
    }
    const result: TableRowGroup[] = [...buckets.entries()]
      .sort((a, b) => a[1].label.localeCompare(b[1].label))
      .map(([key, b]) => ({ key, label: b.label, color: b.color, cards: b.cards, completePct: computeCompletePct(b.cards) }))
    if (unassigned.length > 0) {
      result.push({
        key: '__unassigned__',
        label: 'Unassigned',
        color: null,
        cards: unassigned,
        completePct: computeCompletePct(unassigned),
      })
    }
    return result
  }

  if (groupBy.startsWith('field:')) {
    const fieldId = groupBy.slice('field:'.length)
    const field = context.customFields.find((f) => f.id === fieldId)
    if (!field) {
      return [{ key: 'all', label: 'All', color: null, cards, completePct: computeCompletePct(cards) }]
    }
    for (const opt of field.options) {
      buckets.set(opt, { label: opt, color: null, cards: [] })
    }
    const empty: CardSummary[] = []
    for (const card of cards) {
      const val = card.customValues?.[field.id]
      if (val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0)) {
        empty.push(card)
        continue
      }
      const values = Array.isArray(val) ? val.map(String) : [String(val)]
      for (const v of values) {
        push(v, v, null, card)
      }
    }
    const result: TableRowGroup[] = [...buckets.entries()]
      .filter(([, b]) => b.cards.length > 0)
      .map(([key, b]) => ({ key, label: b.label, color: b.color, cards: b.cards, completePct: computeCompletePct(b.cards) }))
    if (empty.length > 0) {
      result.push({
        key: '__empty__',
        label: `No ${field.name}`,
        color: null,
        cards: empty,
        completePct: computeCompletePct(empty),
      })
    }
    return result
  }

  return [{ key: 'all', label: 'All', color: null, cards, completePct: computeCompletePct(cards) }]
}
