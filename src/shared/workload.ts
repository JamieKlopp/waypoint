import type { CardSummary, CustomFieldDef, List, Member } from './types'

export type WorkloadUnit = 'cards' | string
export type WorkloadStatus = 'normal' | 'near_capacity' | 'overloaded'

export interface WorkloadWeekBucket {
  start: string // YYYY-MM-DD (Monday UTC)
  end: string // YYYY-MM-DD (Sunday UTC)
  label: string
  isCurrent: boolean
}

export interface WorkloadCardEntry {
  card: CardSummary
  listTitle: string
  totalLoad: number
  weekLoad: number
}

export interface WorkloadCell {
  weekStart: string
  weekEnd: string
  totalLoad: number
  capacity: number
  ratio: number
  status: WorkloadStatus
  cards: WorkloadCardEntry[]
}

export interface WorkloadRow {
  memberId: string | null
  displayName: string
  initials: string
  color: string
  avatarUrl?: string | null
  memberType?: 'human' | 'agent'
  isUnassigned: boolean
  cells: WorkloadCell[]
  totalLoad: number
  overloadedWeeks: number
}

export interface WorkloadGrid {
  weeks: WorkloadWeekBucket[]
  rows: WorkloadRow[]
  unit: WorkloadUnit
  unitLabel: string
  capacityPerWeek: number
  totalScheduledCards: number
  unscheduledCards: number
  overloadedCells: number
}

export interface BuildWorkloadInput {
  cards: CardSummary[]
  lists: List[]
  members: Member[]
  customFields?: CustomFieldDef[]
  startDate?: Date | string
  weekCount?: number
  unit?: WorkloadUnit
  capacityPerWeek?: number
  includeCompleted?: boolean
  now?: Date
}

const DAY_MS = 86_400_000
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Returns Monday 00:00:00 UTC of the ISO week containing `date`. */
export function startOfIsoWeek(date: Date): Date {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = utc.getUTCDay() // 0 = Sun, 1 = Mon, ...
  const diff = day === 0 ? -6 : 1 - day
  utc.setUTCDate(utc.getUTCDate() + diff)
  return utc
}

export function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatWeekLabel(start: Date, end: Date): string {
  const sm = MONTH_SHORT[start.getUTCMonth()]
  const em = MONTH_SHORT[end.getUTCMonth()]
  const sd = start.getUTCDate()
  const ed = end.getUTCDate()
  return sm === em ? `${sm} ${sd}–${ed}` : `${sm} ${sd} – ${em} ${ed}`
}

function parseUtcDayMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

function roundLoad(value: number): number {
  return Math.round(value * 100) / 100
}

export function defaultCapacityForUnit(unit: WorkloadUnit): number {
  return unit === 'cards' ? 5 : 40
}

export function buildWorkloadGrid(input: BuildWorkloadInput): WorkloadGrid {
  const now = input.now ?? new Date()
  const currentWeekStart = startOfIsoWeek(now)
  const currentWeekKey = formatUtcDate(currentWeekStart)

  const anchorDate =
    input.startDate instanceof Date
      ? input.startDate
      : typeof input.startDate === 'string' && Number.isFinite(Date.parse(input.startDate))
        ? new Date(Date.parse(input.startDate))
        : now
  const firstWeek = startOfIsoWeek(anchorDate)
  const weekCount = Math.max(1, Math.min(12, Math.floor(input.weekCount ?? 6)))

  const weeks: WorkloadWeekBucket[] = []
  const weekRanges: Array<{ startMs: number; endMs: number }> = []
  for (let i = 0; i < weekCount; i++) {
    const start = new Date(firstWeek.getTime() + i * 7 * DAY_MS)
    const end = new Date(start.getTime() + 6 * DAY_MS)
    const startKey = formatUtcDate(start)
    weeks.push({
      start: startKey,
      end: formatUtcDate(end),
      label: formatWeekLabel(start, end),
      isCurrent: startKey === currentWeekKey,
    })
    weekRanges.push({ startMs: start.getTime(), endMs: end.getTime() })
  }

  const numericFields = (input.customFields ?? []).filter((f) => f.fieldType === 'number')
  const requestedUnit = input.unit ?? 'cards'
  const matchedField = requestedUnit === 'cards' ? null : numericFields.find((f) => f.id === requestedUnit) ?? null
  const unit: WorkloadUnit = matchedField ? matchedField.id : 'cards'
  const unitLabel = matchedField ? matchedField.name : 'Cards'
  const capacityPerWeek =
    typeof input.capacityPerWeek === 'number' && Number.isFinite(input.capacityPerWeek) && input.capacityPerWeek > 0
      ? input.capacityPerWeek
      : defaultCapacityForUnit(unit)

  const openListMap = new Map<string, string>()
  for (const list of input.lists) {
    if (!list.archivedAt) openListMap.set(list.id, list.title)
  }

  const includeCompleted = input.includeCompleted ?? true
  const activeCards = input.cards.filter((c) => {
    if (c.archivedAt) return false
    if (!openListMap.has(c.listId)) return false
    if (!includeCompleted && c.dueComplete) return false
    return true
  })

  // Build rows for all active members + Unassigned
  const memberMap = new Map<string, Member>()
  for (const m of input.members) {
    if (!m.deactivated) memberMap.set(m.id, m)
  }

  // Ensure any member assigned on an active card appears even if deactivated
  for (const c of activeCards) {
    for (const mid of c.memberIds) {
      if (!memberMap.has(mid)) {
        const found = input.members.find((m) => m.id === mid)
        if (found) memberMap.set(mid, found)
      }
    }
  }

  const orderedMembers = [...memberMap.values()].sort((a, b) => a.displayName.localeCompare(b.displayName))
  const rowIndex = new Map<string, WorkloadRow>()

  const makeEmptyRow = (
    memberId: string | null,
    displayName: string,
    initials: string,
    color: string,
    isUnassigned: boolean,
    avatarUrl?: string | null,
    memberType?: 'human' | 'agent',
  ): WorkloadRow => ({
    memberId,
    displayName,
    initials,
    color,
    avatarUrl: avatarUrl ?? null,
    memberType: memberType ?? 'human',
    isUnassigned,
    cells: weeks.map((w) => ({
      weekStart: w.start,
      weekEnd: w.end,
      totalLoad: 0,
      capacity: capacityPerWeek,
      ratio: 0,
      status: 'normal',
      cards: [],
    })),
    totalLoad: 0,
    overloadedWeeks: 0,
  })

  const rows: WorkloadRow[] = []
  for (const m of orderedMembers) {
    const row = makeEmptyRow(m.id, m.displayName, m.initials, m.color, false, m.avatarUrl, m.memberType ?? 'human')
    rowIndex.set(m.id, row)
    rows.push(row)
  }
  const unassignedRow = makeEmptyRow(null, 'Unassigned', '—', '#8c959f', true, null)
  rowIndex.set('__unassigned__', unassignedRow)

  let totalScheduledCards = 0
  let unscheduledCards = 0

  for (const card of activeCards) {
    const startMs = parseUtcDayMs(card.startAt)
    const dueMs = parseUtcDayMs(card.dueAt)
    if (startMs === null && dueMs === null) {
      unscheduledCards++
      continue
    }
    const spanStart = startMs !== null && dueMs !== null ? Math.min(startMs, dueMs) : (startMs ?? dueMs)!
    const spanEnd = startMs !== null && dueMs !== null ? Math.max(startMs, dueMs) : (dueMs ?? startMs)!

    // Find all week buckets across the full span (even outside the visible window) to split numeric effort accurately
    const firstSpanWeekMs = startOfIsoWeek(new Date(spanStart)).getTime()
    const lastSpanWeekMs = startOfIsoWeek(new Date(spanEnd)).getTime()
    const totalSpanWeeks = Math.max(1, Math.round((lastSpanWeekMs - firstSpanWeekMs) / (7 * DAY_MS)) + 1)

    let cardLoad = 1
    if (matchedField) {
      const rawVal = card.customValues?.[matchedField.id]
      const num = typeof rawVal === 'number' ? rawVal : typeof rawVal === 'string' && rawVal.trim() !== '' ? Number(rawVal) : 0
      cardLoad = Number.isFinite(num) && num > 0 ? num : 0
    }
    const perWeekLoad = matchedField ? roundLoad(cardLoad / totalSpanWeeks) : 1

    let matchedAnyVisibleWeek = false
    const listTitle = openListMap.get(card.listId) ?? ''
    const assignees = card.memberIds.length > 0 ? card.memberIds : ['__unassigned__']

    for (let wi = 0; wi < weekRanges.length; wi++) {
      const wr = weekRanges[wi]
      if (spanEnd < wr.startMs || spanStart > wr.endMs) continue
      matchedAnyVisibleWeek = true
      for (const assigneeKey of assignees) {
        const row = rowIndex.get(assigneeKey) ?? unassignedRow
        const cell = row.cells[wi]
        cell.totalLoad = roundLoad(cell.totalLoad + perWeekLoad)
        cell.cards.push({
          card,
          listTitle,
          totalLoad: cardLoad,
          weekLoad: perWeekLoad,
        })
      }
    }

    if (matchedAnyVisibleWeek) totalScheduledCards++
  }

  // Include Unassigned row if it has any cards or if there are no member rows
  const hasUnassignedCards = unassignedRow.cells.some((c) => c.cards.length > 0)
  if (hasUnassignedCards || rows.length === 0) {
    rows.push(unassignedRow)
  }

  let overloadedCells = 0
  for (const row of rows) {
    let rowTotal = 0
    let rowOverloaded = 0
    for (const cell of row.cells) {
      cell.totalLoad = roundLoad(cell.totalLoad)
      rowTotal = roundLoad(rowTotal + cell.totalLoad)
      cell.ratio = capacityPerWeek > 0 ? roundLoad(cell.totalLoad / capacityPerWeek) : 0
      if (cell.totalLoad > capacityPerWeek) {
        cell.status = 'overloaded'
        rowOverloaded++
        overloadedCells++
      } else if (cell.ratio >= 0.8) {
        cell.status = 'near_capacity'
      } else {
        cell.status = 'normal'
      }
    }
    row.totalLoad = rowTotal
    row.overloadedWeeks = rowOverloaded
  }

  return {
    weeks,
    rows,
    unit,
    unitLabel,
    capacityPerWeek,
    totalScheduledCards,
    unscheduledCards,
    overloadedCells,
  }
}

/** Shifts an ISO timestamp string by `deltaDays` (e.g. +7 or -7) preserving UTC time-of-day. */
export function shiftIsoByDays(iso: string | null | undefined, deltaDays: number): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return new Date(ms + deltaDays * DAY_MS).toISOString()
}
