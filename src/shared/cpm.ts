import { addDays, dayDiff, localDay, rangeDays } from './schedule'
import type { CardDependency, CardSummary, DependencyType, List } from './types'

export interface TimelineRow {
  card: CardSummary
  /** 1-based spreadsheet/project-plan row number used in Predecessor shorthand (e.g. 2FS+1d). */
  rowNumber: number
  /** 0 for top-level tasks, 1 for children, 2 for grandchildren, etc. */
  depth: number
  parentId: string | null
  childIds: string[]
  hasChildren: boolean
  isSummary: boolean
}

export interface EffectiveTaskSchedule {
  cardId: string
  startDay: string | null
  endDay: string | null
  /** 0 for milestones, inclusive day count (>= 1) for normal tasks, null if undated. */
  durationDays: number | null
  percentComplete: number
  isSummary: boolean
  isMilestone: boolean
}

export interface ParsedPredecessor {
  predecessorCardId: string
  rowNumber: number
  depType: DependencyType
  lagDays: number
}

export interface CpmTaskResult {
  cardId: string
  earlyStart: number
  earlyFinish: number
  lateStart: number
  lateFinish: number
  totalFloat: number
  isCritical: boolean
}

export interface CpmResult {
  tasks: Map<string, CpmTaskResult>
  criticalTaskIds: Set<string>
  criticalDepIds: Set<string>
  projectStart: string | null
  projectEnd: string | null
  projectDurationDays: number
}

function compareCards(a: CardSummary, b: CardSummary, listIndex: Map<string, number>, fallbackIndex: Map<string, number>): number {
  const ao = a.timelineOrder
  const bo = b.timelineOrder
  if (ao !== null && ao !== undefined && bo !== null && bo !== undefined && ao !== bo) return ao - bo
  if (ao !== null && ao !== undefined && (bo === null || bo === undefined)) return -1
  if ((ao === null || ao === undefined) && bo !== null && bo !== undefined) return 1
  const la = listIndex.get(a.listId) ?? Number.MAX_SAFE_INTEGER
  const lb = listIndex.get(b.listId) ?? Number.MAX_SAFE_INTEGER
  if (la !== lb) return la - lb
  const fa = fallbackIndex.get(a.id) ?? 0
  const fb = fallbackIndex.get(b.id) ?? 0
  if (fa !== fb) return fa - fb
  return a.number - b.number
}

/**
 * Builds the flat DFS-ordered task tree for Timeline view, with 1-based row numbers and nesting depth.
 * Safely guards against orphaned or cyclic parent references.
 */
export function buildTimelineTree(cards: CardSummary[], lists: List[] = []): TimelineRow[] {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const listIndex = new Map(lists.map((l, idx) => [l.id, idx]))
  const fallbackIndex = new Map(cards.map((c, idx) => [c.id, idx]))

  // Sanitize parent pointers: drop missing parents and break any accidental cycle.
  const effectiveParent = new Map<string, string | null>()
  for (const card of cards) {
    let pid = card.parentCardId ?? null
    if (!pid || !byId.has(pid) || pid === card.id) {
      effectiveParent.set(card.id, null)
      continue
    }
    const seen = new Set<string>([card.id])
    let cur: string | null = pid
    let cyclic = false
    while (cur) {
      if (seen.has(cur)) {
        cyclic = true
        break
      }
      seen.add(cur)
      cur = byId.get(cur)?.parentCardId ?? null
    }
    effectiveParent.set(card.id, cyclic ? null : pid)
  }

  const childrenMap = new Map<string | null, CardSummary[]>()
  for (const card of cards) {
    const pid = effectiveParent.get(card.id) ?? null
    const arr = childrenMap.get(pid) ?? []
    arr.push(card)
    childrenMap.set(pid, arr)
  }
  for (const arr of childrenMap.values()) {
    arr.sort((a, b) => compareCards(a, b, listIndex, fallbackIndex))
  }

  const rows: TimelineRow[] = []
  const visited = new Set<string>()

  const visit = (card: CardSummary, depth: number, parentId: string | null) => {
    if (visited.has(card.id)) return
    visited.add(card.id)
    const kids = childrenMap.get(card.id) ?? []
    const row: TimelineRow = {
      card,
      rowNumber: rows.length + 1,
      depth,
      parentId,
      childIds: kids.map((k) => k.id),
      hasChildren: kids.length > 0,
      isSummary: kids.length > 0,
    }
    rows.push(row)
    for (const kid of kids) visit(kid, depth + 1, card.id)
  }

  for (const rootCard of childrenMap.get(null) ?? []) {
    visit(rootCard, 0, null)
  }
  // Safety net: append any unvisited cards as top-level.
  for (const card of cards) {
    if (!visited.has(card.id)) visit(card, 0, null)
  }

  return rows
}

/**
 * Computes effective schedule and bottom-up summary rollups for every row:
 * - Parent tasks get min(children start), max(children end), total span duration,
 *   and duration-weighted percentComplete.
 * - Milestones have duration 0 and startDay === endDay.
 */
export function computeSummaryRollups(rows: TimelineRow[]): Map<string, EffectiveTaskSchedule> {
  const byId = new Map(rows.map((r) => [r.card.id, r]))
  const result = new Map<string, EffectiveTaskSchedule>()

  const compute = (cardId: string, stack: Set<string>): EffectiveTaskSchedule => {
    const cached = result.get(cardId)
    if (cached) return cached
    const row = byId.get(cardId)!
    const card = row.card

    if (!row.isSummary || stack.has(cardId)) {
      const bounds = rangeDays({ startAt: card.startAt, dueAt: card.dueAt })
      const isMilestone = !!card.isMilestone
      let startDay = bounds?.start ?? null
      let endDay = bounds?.end ?? null
      if (isMilestone && (startDay || endDay)) {
        const d = endDay ?? startDay!
        startDay = d
        endDay = d
      }
      const dur =
        startDay && endDay
          ? isMilestone
            ? 0
            : Math.max(1, dayDiff(startDay, endDay) + 1)
          : null
      const pct = card.dueComplete && (card.percentComplete ?? 0) === 0
        ? 100
        : Math.max(0, Math.min(100, Math.round(card.percentComplete ?? 0)))
      const info: EffectiveTaskSchedule = {
        cardId,
        startDay,
        endDay,
        durationDays: dur,
        percentComplete: pct,
        isSummary: false,
        isMilestone,
      }
      result.set(cardId, info)
      return info
    }

    stack.add(cardId)
    const childInfos = row.childIds.map((cid) => compute(cid, stack))
    stack.delete(cardId)

    let minStart: string | null = null
    let maxEnd: string | null = null
    let weightedSum = 0
    let totalWeight = 0

    for (const ci of childInfos) {
      if (ci.startDay && (!minStart || ci.startDay < minStart)) minStart = ci.startDay
      if (ci.endDay && (!maxEnd || ci.endDay > maxEnd)) maxEnd = ci.endDay
      const weight = Math.max(1, ci.durationDays ?? 1)
      weightedSum += ci.percentComplete * weight
      totalWeight += weight
    }

    const dur =
      minStart && maxEnd
        ? Math.max(1, dayDiff(minStart, maxEnd) + 1)
        : null
    const pct = totalWeight > 0 ? Math.max(0, Math.min(100, Math.round(weightedSum / totalWeight))) : 0

    const info: EffectiveTaskSchedule = {
      cardId,
      startDay: minStart,
      endDay: maxEnd,
      durationDays: dur,
      percentComplete: pct,
      isSummary: true,
      isMilestone: false,
    }
    result.set(cardId, info)
    return info
  }

  for (const row of rows) compute(row.card.id, new Set())
  return result
}

const PRED_TOKEN_RE = /^(\d+)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+)\s*(?:d|day|days)?)?$/i

/**
 * Parses spreadsheet / project-plan predecessor shorthand such as:
 *   "2", "2FS", "2FS+2d", "3SS-1d", "1, 2FS+1d"
 */
export function parsePredecessors(
  raw: string,
  rowNumberToCardId: Map<number, string>,
  selfCardId: string,
): { ok: true; items: ParsedPredecessor[] } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, items: [] }

  const tokens = trimmed.split(/[,;]+/).map((t) => t.trim()).filter(Boolean)
  const items: ParsedPredecessor[] = []
  const seen = new Set<string>()

  for (const token of tokens) {
    const m = PRED_TOKEN_RE.exec(token)
    if (!m) {
      return { ok: false, error: `Invalid predecessor "${token}". Use format like 2, 2FS+2d, or 3SS-1d.` }
    }
    const rowNumber = Number(m[1])
    const cardId = rowNumberToCardId.get(rowNumber)
    if (!cardId) {
      return { ok: false, error: `Row #${rowNumber} does not exist.` }
    }
    if (cardId === selfCardId) {
      return { ok: false, error: `Task cannot depend on itself (row #${rowNumber}).` }
    }
    if (seen.has(cardId)) {
      return { ok: false, error: `Duplicate predecessor row #${rowNumber}.` }
    }
    seen.add(cardId)
    const depType = ((m[2] ?? 'FS').toUpperCase() as DependencyType)
    let lagDays = 0
    if (m[3] && m[4]) {
      lagDays = Number(m[4]) * (m[3] === '-' ? -1 : 1)
    }
    items.push({ predecessorCardId: cardId, rowNumber, depType, lagDays })
  }

  return { ok: true, items }
}

/** Formats a task's incoming dependencies into spreadsheet / project-plan shorthand. */
export function formatPredecessors(
  deps: Pick<CardDependency, 'predecessorCardId' | 'depType' | 'lagDays'>[],
  rowNumberByCardId: Map<string, number>,
): string {
  const parts: Array<{ row: number; text: string }> = []
  for (const d of deps) {
    const row = rowNumberByCardId.get(d.predecessorCardId)
    if (!row) continue
    const lag = d.lagDays || 0
    const lagStr = lag === 0 ? '' : lag > 0 ? `+${lag}d` : `${lag}d`
    if (d.depType === 'FS' && lag === 0) {
      parts.push({ row, text: String(row) })
    } else {
      parts.push({ row, text: `${row}${d.depType}${lagStr}` })
    }
  }
  parts.sort((a, b) => a.row - b.row)
  return parts.map((p) => p.text).join(', ')
}

/** Returns true if a directed graph of (predecessor -> successor) edges contains a cycle. */
export function hasDependencyCycle(edges: Array<{ predecessorCardId: string; successorCardId: string }>): boolean {
  const adj = new Map<string, string[]>()
  const nodes = new Set<string>()
  for (const e of edges) {
    if (e.predecessorCardId === e.successorCardId) return true
    nodes.add(e.predecessorCardId)
    nodes.add(e.successorCardId)
    const arr = adj.get(e.predecessorCardId) ?? []
    arr.push(e.successorCardId)
    adj.set(e.predecessorCardId, arr)
  }

  // 0 = unvisited, 1 = visiting, 2 = done
  const state = new Map<string, number>()
  const dfs = (u: string): boolean => {
    state.set(u, 1)
    for (const v of adj.get(u) ?? []) {
      const st = state.get(v) ?? 0
      if (st === 1) return true
      if (st === 0 && dfs(v)) return true
    }
    state.set(u, 2)
    return false
  }

  for (const n of nodes) {
    if ((state.get(n) ?? 0) === 0) {
      if (dfs(n)) return true
    }
  }
  return false
}

export interface DaySpan {
  startDay: string | null
  endDay: string | null
  isMilestone: boolean
}

/**
 * Given a predecessor's schedule and a successor's current schedule + dependency type & lag,
 * returns the minimum valid successor (startDay, endDay) if it needs to shift forward,
 * or the unchanged dates with shifted: false.
 */
export function computeConstrainedDates(
  pred: DaySpan,
  succ: DaySpan,
  depType: DependencyType,
  lagDays: number,
): { startDay: string; endDay: string; shifted: boolean } | null {
  if (!pred.startDay || !pred.endDay) return null

  const succHasDates = !!(succ.startDay && succ.endDay)
  const succDur = succ.isMilestone
    ? 0
    : succHasDates
      ? Math.max(1, dayDiff(succ.startDay!, succ.endDay!) + 1)
      : 1
  const succSpanOffset = succ.isMilestone ? 0 : Math.max(0, succDur - 1)

  let minSuccStart: string
  switch (depType) {
    case 'FS':
      // Finish-to-Start: regular task ending on day D lets successor start on D + 1 + lag;
      // 0-day milestone on day D lets successor start on D + lag.
      minSuccStart = addDays(pred.endDay, (pred.isMilestone ? 0 : 1) + lagDays)
      break
    case 'SS':
      minSuccStart = addDays(pred.startDay, lagDays)
      break
    case 'FF': {
      const minSuccEnd = addDays(pred.endDay, lagDays)
      minSuccStart = addDays(minSuccEnd, -succSpanOffset)
      break
    }
    case 'SF': {
      const minSuccEnd = addDays(pred.startDay, lagDays)
      minSuccStart = addDays(minSuccEnd, -succSpanOffset)
      break
    }
  }

  if (!succHasDates || succ.startDay! < minSuccStart) {
    const nextStart = minSuccStart
    const nextEnd = succ.isMilestone ? nextStart : addDays(nextStart, succSpanOffset)
    return { startDay: nextStart, endDay: nextEnd, shifted: true }
  }

  return { startDay: succ.startDay!, endDay: succ.endDay!, shifted: false }
}

/**
 * Critical Path Method (CPM) over all dated leaf tasks and their dependencies.
 * Computes ES, EF, LS, LF, Total Float, and identifies critical tasks (float <= 0)
 * and critical dependency links.
 */
export function computeCriticalPath(
  rows: TimelineRow[],
  rollups: Map<string, EffectiveTaskSchedule>,
  dependencies: CardDependency[],
): CpmResult {
  const leafIds = new Set<string>()
  const datedLeaves: Array<{ id: string; startDay: string; endDay: string; isMilestone: boolean }> = []

  for (const row of rows) {
    const info = rollups.get(row.card.id)
    if (!info || info.isSummary || !info.startDay || !info.endDay) continue
    leafIds.add(row.card.id)
    datedLeaves.push({
      id: row.card.id,
      startDay: info.startDay,
      endDay: info.endDay,
      isMilestone: info.isMilestone,
    })
  }

  if (datedLeaves.length === 0) {
    return {
      tasks: new Map(),
      criticalTaskIds: new Set(),
      criticalDepIds: new Set(),
      projectStart: null,
      projectEnd: null,
      projectDurationDays: 0,
    }
  }

  let projectStart = datedLeaves[0].startDay
  let projectEnd = datedLeaves[0].endDay
  for (const t of datedLeaves) {
    if (t.startDay < projectStart) projectStart = t.startDay
    if (t.endDay > projectEnd) projectEnd = t.endDay
  }

  // Convert each dated leaf into integer offsets relative to projectStart.
  // A 3-day task on days [0, 1, 2] has start=0, dur=3, finish=3.
  // A milestone on day 2 has start=2, dur=0, finish=2.
  const baseStart = new Map<string, number>()
  const dur = new Map<string, number>()
  for (const t of datedLeaves) {
    const s = dayDiff(projectStart, t.startDay)
    const d = t.isMilestone ? 0 : Math.max(1, dayDiff(t.startDay, t.endDay) + 1)
    baseStart.set(t.id, s)
    dur.set(t.id, d)
  }

  const validDeps = dependencies.filter(
    (d) => leafIds.has(d.predecessorCardId) && leafIds.has(d.successorCardId) && d.predecessorCardId !== d.successorCardId,
  )

  const inDeg = new Map<string, number>()
  const outEdges = new Map<string, CardDependency[]>()
  const inEdges = new Map<string, CardDependency[]>()
  for (const t of datedLeaves) {
    inDeg.set(t.id, 0)
    outEdges.set(t.id, [])
    inEdges.set(t.id, [])
  }
  for (const d of validDeps) {
    outEdges.get(d.predecessorCardId)!.push(d)
    inEdges.get(d.successorCardId)!.push(d)
    inDeg.set(d.successorCardId, (inDeg.get(d.successorCardId) ?? 0) + 1)
  }

  // Kahn's topological sort
  const queue: string[] = []
  for (const [id, deg] of inDeg) if (deg === 0) queue.push(id)
  const topo: string[] = []
  while (queue.length > 0) {
    const u = queue.shift()!
    topo.push(u)
    for (const e of outEdges.get(u) ?? []) {
      const next = (inDeg.get(e.successorCardId) ?? 1) - 1
      inDeg.set(e.successorCardId, next)
      if (next === 0) queue.push(e.successorCardId)
    }
  }
  // Append any remaining nodes if graph had a cycle, and break back-edges so CPM runs on a strict DAG
  if (topo.length < datedLeaves.length) {
    const inTopo = new Set(topo)
    for (const t of datedLeaves) if (!inTopo.has(t.id)) topo.push(t.id)
  }
  const topoIndex = new Map<string, number>()
  topo.forEach((id, idx) => topoIndex.set(id, idx))

  const dagDeps = validDeps.filter((d) => (topoIndex.get(d.predecessorCardId) ?? 0) < (topoIndex.get(d.successorCardId) ?? 0))
  const dagOutEdges = new Map<string, CardDependency[]>()
  const dagInEdges = new Map<string, CardDependency[]>()
  for (const t of datedLeaves) {
    dagOutEdges.set(t.id, [])
    dagInEdges.set(t.id, [])
  }
  for (const d of dagDeps) {
    dagOutEdges.get(d.predecessorCardId)!.push(d)
    dagInEdges.get(d.successorCardId)!.push(d)
  }

  // Forward pass (pure topological longest-path CPM over dependency network)
  // When a board has dependencies, root tasks start at ES=0 and dependent tasks derive ES strictly
  // from their incoming dependencies (so manual/weekend gaps between dates never break the driving chain).
  // When a board has no dependencies at all, preserve each task's scheduled baseStart offset.
  const hasNetwork = dagDeps.length > 0
  const ES = new Map<string, number>()
  const EF = new Map<string, number>()
  for (const id of topo) {
    const d = dur.get(id)!
    const incoming = dagInEdges.get(id) ?? []
    let es: number
    if (!hasNetwork) {
      es = baseStart.get(id)!
    } else if (incoming.length === 0) {
      es = 0
    } else {
      es = -Infinity
      for (const e of incoming) {
        const uES = ES.get(e.predecessorCardId) ?? 0
        const uEF = EF.get(e.predecessorCardId) ?? uES + (dur.get(e.predecessorCardId) ?? 0)
        const L = e.lagDays || 0
        let reqES = 0
        if (e.depType === 'FS') reqES = uEF + L
        else if (e.depType === 'SS') reqES = uES + L
        else if (e.depType === 'FF') reqES = uEF + L - d
        else if (e.depType === 'SF') reqES = uES + L - d
        if (reqES > es) es = reqES
      }
      if (!Number.isFinite(es) || es < 0) es = 0
    }
    ES.set(id, es)
    EF.set(id, es + d)
  }

  let projectFinish = 0
  for (const ef of EF.values()) if (ef > projectFinish) projectFinish = ef

  // Backward pass
  const LS = new Map<string, number>()
  const LF = new Map<string, number>()
  for (const id of topo) {
    LF.set(id, projectFinish)
    LS.set(id, projectFinish - dur.get(id)!)
  }

  for (let i = topo.length - 1; i >= 0; i--) {
    const u = topo[i]
    const du = dur.get(u)!
    let lf = LF.get(u)!
    let ls = lf - du
    for (const e of dagOutEdges.get(u) ?? []) {
      const vLS = LS.get(e.successorCardId)!
      const vLF = LF.get(e.successorCardId)!
      const L = e.lagDays || 0
      if (e.depType === 'FS') {
        lf = Math.min(lf, vLS - L)
        ls = lf - du
      } else if (e.depType === 'SS') {
        ls = Math.min(ls, vLS - L)
        lf = ls + du
      } else if (e.depType === 'FF') {
        lf = Math.min(lf, vLF - L)
        ls = lf - du
      } else if (e.depType === 'SF') {
        ls = Math.min(ls, vLF - L)
        lf = ls + du
      }
    }
    LS.set(u, ls)
    LF.set(u, lf)
  }

  const tasks = new Map<string, CpmTaskResult>()
  const criticalTaskIds = new Set<string>()
  for (const t of datedLeaves) {
    const es = ES.get(t.id)!
    const ef = EF.get(t.id)!
    const ls = LS.get(t.id)!
    const lf = LF.get(t.id)!
    const totalFloat = ls - es
    const isCritical = totalFloat <= 0
    if (isCritical) criticalTaskIds.add(t.id)
    tasks.set(t.id, {
      cardId: t.id,
      earlyStart: es,
      earlyFinish: ef,
      lateStart: ls,
      lateFinish: lf,
      totalFloat,
      isCritical,
    })
  }

  const criticalDepIds = new Set<string>()
  for (const d of dagDeps) {
    if (!criticalTaskIds.has(d.predecessorCardId) || !criticalTaskIds.has(d.successorCardId)) continue
    const uES = ES.get(d.predecessorCardId)!
    const uEF = EF.get(d.predecessorCardId)!
    const vES = ES.get(d.successorCardId)!
    const vEF = EF.get(d.successorCardId)!
    const L = d.lagDays || 0
    let freeGap = 0
    if (d.depType === 'FS') freeGap = vES - (uEF + L)
    else if (d.depType === 'SS') freeGap = vES - (uES + L)
    else if (d.depType === 'FF') freeGap = vEF - (uEF + L)
    else if (d.depType === 'SF') freeGap = vEF - (uES + L)
    if (freeGap <= 0) criticalDepIds.add(d.id)
  }

  return {
    tasks,
    criticalTaskIds,
    criticalDepIds,
    projectStart,
    projectEnd,
    projectDurationDays: projectFinish,
  }
}

/** Helper to derive ISO start/due from YYYY-MM-DD day keys (UTC noon / 17:00 local-safe). */
export function dayKeyToIso(day: string, hour = 12): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, hour, 0, 0, 0).toISOString()
}

export function cardDayBounds(card: Pick<CardSummary, 'startAt' | 'dueAt' | 'isMilestone'>): DaySpan {
  const b = rangeDays({ startAt: card.startAt, dueAt: card.dueAt })
  if (!b) return { startDay: null, endDay: null, isMilestone: !!card.isMilestone }
  if (card.isMilestone) {
    const d = localDay(card.dueAt) || localDay(card.startAt) || b.end
    return { startDay: d, endDay: d, isMilestone: true }
  }
  return { startDay: b.start, endDay: b.end, isMilestone: false }
}