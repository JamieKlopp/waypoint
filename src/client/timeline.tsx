import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BaselineEntry, BoardBaseline, BoardSnapshot, CardDependency, CardSummary, DependencyType, Label, List, Member, ScheduleRepairOption, ScheduleRepairProposal } from '../shared/types'
import { addDays, dayDiff, formatShortDay, isWeekend, localDay, parseDay, todayKey } from '../shared/schedule'
import {
  buildTimelineTree,
  computeCriticalPath,
  computeSummaryRollups,
  dayKeyToIso,
  formatPredecessors,
  parsePredecessors,
  type EffectiveTaskSchedule,
  type TimelineRow,
} from '../shared/cpm'
import { api } from './api'
import { Avatar, messageOf } from './ui'
import { useStore } from './store'
import { AiPmBuilderButton, AiPmBuilderWindow } from './aiPmPanel'
import { AssigneeCell, ColumnHeader, ColumnsMenu, applyAssigneeDiff, useColumnLayout } from './columnControls'
import { TIMELINE_COLUMNS, gridTemplate, totalColumnsWidth } from './columnLayout'
import {
  captureCardSchedules,
  createAddDependencyUndoEntry,
  createMultiCardScheduleUndoEntry,
  createRemoveDependencyUndoEntry,
  diffCardSchedules,
  useTimelineUndo,
  type CardScheduleSnapshot,
} from './timelineUndo'

type PmZoom = 'day' | 'week' | 'month' | 'quarter'

const ROW_HEIGHT = 36
const HEADER_HEIGHT = 52

const DAY_WIDTH: Record<PmZoom, number> = {
  day: 38,
  week: 22,
  month: 10,
  quarter: 4.5,
}

interface DragState {
  mode: 'move' | 'resize-start' | 'resize-end' | 'link'
  cardId: string
  originX: number
  originY: number
  currentX: number
  currentY: number
  origStartDay: string
  origEndDay: string
  isMilestone: boolean
  previewStartDay: string
  previewEndDay: string
  targetCardId: string | null
}

export interface ScheduleTimelineProps {
  snapshot: BoardSnapshot
  filteredCards: CardSummary[]
  people: Map<string, Member>
  labels: Map<string, Label>
  listsById: Map<string, List>
  openLists: List[]
  boardMembers?: Member[]
  onOpenCard: (cardId: string) => void
  onRefresh: () => Promise<void>
}

export function ScheduleTimeline({
  snapshot,
  filteredCards,
  people,
  labels,
  listsById,
  openLists,
  boardMembers,
  onOpenCard,
  onRefresh,
}: ScheduleTimelineProps) {
  const canEdit = snapshot.board.canEdit
  const dependencies = snapshot.dependencies ?? []
  const showToast = useStore((s) => s.showToast)

  const [zoom, setZoom] = useState<PmZoom>('week')
  const [showCriticalPath, setShowCriticalPath] = useState(false)
  const [autoSchedule, setAutoSchedule] = useState(true)
  const [listFilter, setListFilter] = useState('')
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [splitWidth, setSplitWidth] = useState(640)
  const [bannerError, setBannerError] = useState('')
  const [busy, setBusy] = useState(false)
  const [aiBuilderOpen, setAiBuilderOpen] = useState(false)
  const [baselines, setBaselines] = useState<BoardBaseline[]>([])
  const [activeBaselineId, setActiveBaselineId] = useState<string>('')
  const [repairOpen, setRepairOpen] = useState(false)
  const [repairPrompt, setRepairPrompt] = useState('')
  const [repairLoading, setRepairLoading] = useState(false)
  const [repairProposal, setRepairProposal] = useState<ScheduleRepairProposal | null>(null)
  const [repairError, setRepairError] = useState('')

  useEffect(() => {
    let alive = true
    api<{ baselines: BoardBaseline[] }>(`api/boards/${encodeURIComponent(snapshot.board.id)}/baselines`)
      .then((res) => {
        if (!alive) return
        setBaselines(res.baselines ?? [])
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [snapshot.board.id])

  const activeBaseline = useMemo(
    () => baselines.find((b) => b.id === activeBaselineId) ?? null,
    [baselines, activeBaselineId],
  )

  const baselineByCard = useMemo(() => {
    const map = new Map<string, BaselineEntry>()
    if (!activeBaseline) return map
    for (const e of activeBaseline.entries) map.set(e.cardId, e)
    return map
  }, [activeBaseline])
  const columns = useColumnLayout('timeline', snapshot.board.id, TIMELINE_COLUMNS)
  const gridTemplateColumns = gridTemplate(columns.layout, TIMELINE_COLUMNS)
  const gridTotalWidth = totalColumnsWidth(columns.layout, TIMELINE_COLUMNS)
  const measureGrid = useCallback(() => gridPaneRef.current, [])
  const assignableMembers = useMemo(() => {
    if (boardMembers && boardMembers.length > 0) return boardMembers
    return [...people.values()].filter((m) => !m.deactivated)
  }, [boardMembers, people])

  const handleUndoToast = useCallback((text: string) => {
    showToast({ text })
  }, [showToast])

  const handleUndoError = useCallback((err: unknown) => {
    setBannerError(messageOf(err))
  }, [])

  const undo = useTimelineUndo(snapshot.board.id, {
    enabled: canEdit,
    onAfterReplay: onRefresh,
    onToast: handleUndoToast,
    onError: handleUndoError,
  })

  const applyCardScheduleSnapshot = useCallback(async (item: CardScheduleSnapshot) => {
    await api(`api/cards/${item.cardId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        startAt: item.startAt,
        dueAt: item.dueAt,
        ...(item.isMilestone !== undefined ? { isMilestone: item.isMilestone } : {}),
        autoSchedule: false,
      }),
    })
  }, [])

  // Inline title edit
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null)
  const [editingTitleValue, setEditingTitleValue] = useState('')

  // Bottom quick-add row
  const [quickTitle, setQuickTitle] = useState('')
  const quickInputRef = useRef<HTMLInputElement | null>(null)

  // Predecessors inline drafts & per-row error
  const [predDrafts, setPredDrafts] = useState<Record<string, string>>({})
  const [predErrors, setPredErrors] = useState<Record<string, string>>({})

  // Selected dependency popover
  const [selectedDepId, setSelectedDepId] = useState<string | null>(null)

  // Gantt bar / dependency drag state
  const [drag, setDrag] = useState<DragState | null>(null)

  // Refs for synced scrolling
  const gridPaneRef = useRef<HTMLDivElement | null>(null)
  const ganttPaneRef = useRef<HTMLDivElement | null>(null)
  const syncingScrollRef = useRef<'grid' | 'gantt' | null>(null)

  const today = todayKey()
  const dayPx = DAY_WIDTH[zoom]

  // Apply optional list filter (preserving parent rows if a child matches so tree stays intact)
  const cardsForTree = useMemo(() => {
    if (!listFilter) return filteredCards
    const byId = new Map(filteredCards.map((c) => [c.id, c]))
    const keep = new Set<string>()
    for (const c of filteredCards) {
      if (c.listId === listFilter) {
        keep.add(c.id)
        let p = c.parentCardId
        while (p && byId.has(p) && !keep.has(p)) {
          keep.add(p)
          p = byId.get(p)!.parentCardId
        }
      }
    }
    return filteredCards.filter((c) => keep.has(c.id))
  }, [filteredCards, listFilter])

  const allRows = useMemo(() => buildTimelineTree(cardsForTree, snapshot.lists), [cardsForTree, snapshot.lists])
  const rollups = useMemo(() => computeSummaryRollups(allRows), [allRows])
  const cpm = useMemo(() => computeCriticalPath(allRows, rollups, dependencies), [allRows, rollups, dependencies])

  const rowByCardId = useMemo(() => new Map(allRows.map((r) => [r.card.id, r])), [allRows])
  const rowNumberByCardId = useMemo(() => new Map(allRows.map((r) => [r.card.id, r.rowNumber])), [allRows])
  const rowNumberToCardId = useMemo(() => new Map(allRows.map((r) => [r.rowNumber, r.card.id])), [allRows])

  // Incoming dependencies grouped by successor card id
  const depsBySuccessor = useMemo(() => {
    const map = new Map<string, CardDependency[]>()
    for (const d of dependencies) {
      const arr = map.get(d.successorCardId) ?? []
      arr.push(d)
      map.set(d.successorCardId, arr)
    }
    return map
  }, [dependencies])

  // Visible rows (hiding descendants of collapsed parents)
  const visibleRows = useMemo(() => {
    if (collapsedIds.size === 0) return allRows
    const out: TimelineRow[] = []
    const hiddenDepths: number[] = []
    for (const row of allRows) {
      while (hiddenDepths.length > 0 && row.depth <= hiddenDepths[hiddenDepths.length - 1]) {
        hiddenDepths.pop()
      }
      if (hiddenDepths.length > 0) continue
      out.push(row)
      if (row.hasChildren && collapsedIds.has(row.card.id)) {
        hiddenDepths.push(row.depth)
      }
    }
    return out
  }, [allRows, collapsedIds])

  const visibleRowIndex = useMemo(() => {
    const map = new Map<string, number>()
    visibleRows.forEach((r, i) => map.set(r.card.id, i))
    return map
  }, [visibleRows])

  // Compute timeline date window covering all tasks + today with padding
  const { rangeStart, totalDays } = useMemo(() => {
    let minDay = today
    let maxDay = today
    for (const info of rollups.values()) {
      if (info.startDay && info.startDay < minDay) minDay = info.startDay
      if (info.endDay && info.endDay > maxDay) maxDay = info.endDay
    }
    const padBefore = zoom === 'day' ? 7 : zoom === 'week' ? 14 : 30
    const padAfter = zoom === 'day' ? 28 : zoom === 'week' ? 45 : 90
    const start = addDays(minDay, -padBefore)
    const end = addDays(maxDay, padAfter)
    const minSpan = zoom === 'day' ? 45 : zoom === 'week' ? 90 : zoom === 'month' ? 180 : 365
    const days = Math.max(minSpan, dayDiff(start, end) + 1)
    return { rangeStart: start, totalDays: days }
  }, [rollups, today, zoom])

  const timelineWidth = Math.round(totalDays * dayPx)
  const todayOffset = dayDiff(rangeStart, today) * dayPx

  // Scroll to Today on initial mount & when clicking Today
  const scrollToToday = useCallback(() => {
    const el = ganttPaneRef.current
    if (!el) return
    const target = Math.max(0, todayOffset - Math.min(260, el.clientWidth * 0.25))
    el.scrollTo({ left: target, behavior: 'smooth' })
  }, [todayOffset])

  useEffect(() => {
    const el = ganttPaneRef.current
    if (!el) return
    el.scrollLeft = Math.max(0, todayOffset - 180)
  }, [snapshot.board.id])

  // Vertical scroll synchronization between left grid and right Gantt pane
  const handleGridScroll = () => {
    if (syncingScrollRef.current === 'gantt') return
    syncingScrollRef.current = 'grid'
    if (ganttPaneRef.current && gridPaneRef.current) {
      ganttPaneRef.current.scrollTop = gridPaneRef.current.scrollTop
    }
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'grid') syncingScrollRef.current = null
    })
  }

  const handleGanttScroll = () => {
    if (syncingScrollRef.current === 'grid') return
    syncingScrollRef.current = 'gantt'
    if (gridPaneRef.current && ganttPaneRef.current) {
      gridPaneRef.current.scrollTop = ganttPaneRef.current.scrollTop
    }
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'gantt') syncingScrollRef.current = null
    })
  }

  // Draggable vertical splitter
  const startSplitterDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = splitWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(320, Math.min(1100, startWidth + (ev.clientX - startX)))
      setSplitWidth(next)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Inline assignee changes (recorded in the undo history)
  const changeAssignees = async (cardId: string, nextIds: string[], prevIds: string[]) => {
    if (!canEdit) return
    setBannerError('')
    try {
      await applyAssigneeDiff(api, cardId, prevIds, nextIds)
      await onRefresh()
      undo.push({
        label: nextIds.length === 0 ? 'Unassign members' : 'Change assignees',
        async undo() {
          await applyAssigneeDiff(api, cardId, nextIds, prevIds)
        },
        async redo() {
          await applyAssigneeDiff(api, cardId, prevIds, nextIds)
        },
      })
    } catch (err) {
      setBannerError(messageOf(err))
      await onRefresh()
    }
  }

  // Helpers for API mutations
  const runMutation = async (fn: () => Promise<void>) => {
    setBannerError('')
    setBusy(true)
    try {
      await fn()
      await onRefresh()
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const addTask = async (opts: {
    title?: string
    isMilestone?: boolean
    parentCardId?: string | null
    insertAfterCardId?: string | null
    focusRename?: boolean
    startDay?: string
  }) => {
    if (!canEdit || openLists.length === 0) return
    setBannerError('')
    setBusy(true)
    try {
      const sDay = opts.startDay ?? today
      const eDay = opts.isMilestone ? sDay : addDays(sDay, 2)
      const created = await api<CardSummary>(`api/boards/${snapshot.board.id}/timeline/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: opts.title?.trim() || (opts.isMilestone ? 'New milestone' : 'New task'),
          parentCardId: opts.parentCardId ?? null,
          insertAfterCardId: opts.insertAfterCardId ?? null,
          startAt: dayKeyToIso(sDay, 9),
          dueAt: dayKeyToIso(eDay, 17),
          isMilestone: !!opts.isMilestone,
        }),
      })
      await onRefresh()
      undo.push({
        label: opts.isMilestone ? 'Add milestone' : 'Add task',
        async undo() {
          await api(`api/cards/${created.id}/archive`, { method: 'POST' })
        },
        async redo() {
          await api(`api/cards/${created.id}/restore`, { method: 'POST' })
        },
      })
      if (opts.focusRename) {
        setEditingTitleId(created.id)
        setEditingTitleValue(created.title)
      }
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const handleQuickAddSubmit = async () => {
    const title = quickTitle.trim()
    if (!title || !canEdit || openLists.length === 0) return
    setQuickTitle('')
    await addTask({ title })
    requestAnimationFrame(() => quickInputRef.current?.focus())
  }

  const saveTitle = async (card: CardSummary) => {
    const next = editingTitleValue.trim()
    setEditingTitleId(null)
    if (!next || next === card.title) return
    const prevTitle = card.title
    await runMutation(async () => {
      await api(`api/cards/${card.id}`, { method: 'PATCH', body: JSON.stringify({ title: next }) })
      undo.push({
        label: 'Edit title',
        async undo() {
          await api(`api/cards/${card.id}`, { method: 'PATCH', body: JSON.stringify({ title: prevTitle }) })
        },
        async redo() {
          await api(`api/cards/${card.id}`, { method: 'PATCH', body: JSON.stringify({ title: next }) })
        },
      })
    })
  }

  // Indent: nest under the immediately preceding visible row at the same depth
  const indentRow = async (row: TimelineRow) => {
    if (!canEdit) return
    const idx = visibleRows.findIndex((r) => r.card.id === row.card.id)
    if (idx <= 0) return
    let candidate: TimelineRow | null = null
    for (let i = idx - 1; i >= 0; i--) {
      if (visibleRows[i].depth === row.depth) {
        candidate = visibleRows[i]
        break
      }
      if (visibleRows[i].depth < row.depth) break
    }
    if (!candidate) return
    // Expand the new parent so the indented child stays visible
    setCollapsedIds((prev) => {
      if (!prev.has(candidate!.card.id)) return prev
      const next = new Set(prev)
      next.delete(candidate!.card.id)
      return next
    })
    const prevParentId = row.parentId ?? null
    const nextParentId = candidate!.card.id
    await runMutation(async () => {
      await api(`api/cards/${row.card.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentCardId: nextParentId }),
      })
      undo.push({
        label: 'Indent task',
        async undo() {
          await api(`api/cards/${row.card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ parentCardId: prevParentId }),
          })
        },
        async redo() {
          await api(`api/cards/${row.card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ parentCardId: nextParentId }),
          })
        },
      })
    })
  }

  // Outdent: move up one level to grandparent (or top level)
  const outdentRow = async (row: TimelineRow) => {
    if (!canEdit || !row.parentId) return
    const parentRow = rowByCardId.get(row.parentId)
    const prevParentId = row.parentId
    const nextParentId = parentRow?.parentId ?? null
    await runMutation(async () => {
      await api(`api/cards/${row.card.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentCardId: nextParentId }),
      })
      undo.push({
        label: 'Outdent task',
        async undo() {
          await api(`api/cards/${row.card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ parentCardId: prevParentId }),
          })
        },
        async redo() {
          await api(`api/cards/${row.card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ parentCardId: nextParentId }),
          })
        },
      })
    })
  }

  const updateCardDates = async (
    cardId: string,
    nextStartDay: string | null,
    nextEndDay: string | null,
    extra?: { isMilestone?: boolean; label?: string },
  ) => {
    if (!canEdit) return
    let s = nextStartDay
    let e = nextEndDay
    if (extra?.isMilestone) {
      const anchor = e ?? s
      s = anchor
      e = anchor
    } else if (s && e && s > e) {
      e = s
    }
    const beforeMap = captureCardSchedules(snapshot.cards)
    setBannerError('')
    setBusy(true)
    try {
      await api(`api/cards/${cardId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          startAt: s ? dayKeyToIso(s, 9) : null,
          dueAt: e ? dayKeyToIso(e, 17) : null,
          ...(extra?.isMilestone !== undefined ? { isMilestone: extra.isMilestone } : {}),
          autoSchedule,
        }),
      })
      await onRefresh()
      const afterCards = useStore.getState().snapshot?.cards ?? []
      const { beforeChanged, afterChanged } = diffCardSchedules(beforeMap, afterCards)
      if (beforeChanged.length > 0) {
        undo.push(
          createMultiCardScheduleUndoEntry({
            label: extra?.label ?? 'Edit task dates',
            beforeChanged,
            afterChanged,
            applySchedule: applyCardScheduleSnapshot,
          }),
        )
      }
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const updateDuration = async (card: CardSummary, info: EffectiveTaskSchedule, rawVal: string) => {
    if (!canEdit || info.isSummary) return
    const n = Math.round(Number(rawVal))
    if (!Number.isFinite(n) || n < 0) return
    const startDay = info.startDay ?? today
    if (n === 0) {
      await updateCardDates(card.id, startDay, startDay, { isMilestone: true, label: 'Toggle milestone' })
    } else {
      const endDay = addDays(startDay, n - 1)
      await updateCardDates(card.id, startDay, endDay, {
        isMilestone: false,
        label: info.isMilestone ? 'Toggle milestone' : 'Edit duration',
      })
    }
  }

  const updatePercentComplete = async (card: CardSummary, rawVal: string) => {
    if (!canEdit) return
    const n = Math.max(0, Math.min(100, Math.round(Number(rawVal) || 0)))
    const prevVal = card.percentComplete ?? 0
    if (n === prevVal) return
    await runMutation(async () => {
      await api(`api/cards/${card.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ percentComplete: n }),
      })
      undo.push({
        label: 'Edit % complete',
        async undo() {
          await api(`api/cards/${card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ percentComplete: prevVal }),
          })
        },
        async redo() {
          await api(`api/cards/${card.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ percentComplete: n }),
          })
        },
      })
    })
  }

  const moveCardToList = async (card: CardSummary, nextListId: string) => {
    if (!canEdit || !nextListId || nextListId === card.listId) return
    const prevListId = card.listId
    const prevIndex = Math.max(
      0,
      snapshot.cards.filter((c) => !c.archivedAt && c.listId === prevListId).findIndex((c) => c.id === card.id),
    )
    await runMutation(async () => {
      await api(`api/cards/${card.id}/move`, {
        method: 'POST',
        body: JSON.stringify({ listId: nextListId, index: 0 }),
      })
      undo.push({
        label: 'Change list',
        async undo() {
          await api(`api/cards/${card.id}/move`, {
            method: 'POST',
            body: JSON.stringify({ listId: prevListId, index: prevIndex }),
          })
        },
        async redo() {
          await api(`api/cards/${card.id}/move`, {
            method: 'POST',
            body: JSON.stringify({ listId: nextListId, index: 0 }),
          })
        },
      })
    })
  }

  const commitPredecessors = async (cardId: string, raw: string) => {
    if (!canEdit) return
    const parsed = parsePredecessors(raw, rowNumberToCardId, cardId)
    if (!parsed.ok) {
      setPredErrors((prev) => ({ ...prev, [cardId]: parsed.error }))
      return
    }
    setPredErrors((prev) => {
      if (!(cardId in prev)) return prev
      const next = { ...prev }
      delete next[cardId]
      return next
    })
    setPredDrafts((prev) => {
      const next = { ...prev }
      delete next[cardId]
      return next
    })
    const prevPredecessors = dependencies
      .filter((d) => d.successorCardId === cardId)
      .map((d) => ({
        predecessorCardId: d.predecessorCardId,
        depType: d.depType,
        lagDays: d.lagDays,
      }))
    const nextPredecessors = parsed.items.map((p) => ({
      predecessorCardId: p.predecessorCardId,
      depType: p.depType,
      lagDays: p.lagDays,
    }))
    const beforeMap = captureCardSchedules(snapshot.cards)
    try {
      setBannerError('')
      await api(`api/cards/${cardId}/predecessors`, {
        method: 'PUT',
        body: JSON.stringify({
          predecessors: nextPredecessors,
          autoSchedule,
        }),
      })
      await onRefresh()
      const afterCards = useStore.getState().snapshot?.cards ?? []
      const { beforeChanged, afterChanged } = diffCardSchedules(beforeMap, afterCards)
      undo.push({
        label: nextPredecessors.length > prevPredecessors.length
          ? 'Add dependency'
          : nextPredecessors.length < prevPredecessors.length
            ? 'Remove dependency'
            : 'Edit dependencies',
        async undo() {
          await api(`api/cards/${cardId}/predecessors`, {
            method: 'PUT',
            body: JSON.stringify({ predecessors: prevPredecessors, autoSchedule: false }),
          })
          for (const item of beforeChanged) {
            await applyCardScheduleSnapshot(item)
          }
        },
        async redo() {
          await api(`api/cards/${cardId}/predecessors`, {
            method: 'PUT',
            body: JSON.stringify({ predecessors: nextPredecessors, autoSchedule: false }),
          })
          for (const item of afterChanged) {
            await applyCardScheduleSnapshot(item)
          }
        },
      })
    } catch (err) {
      setPredErrors((prev) => ({ ...prev, [cardId]: messageOf(err) }))
    }
  }

  const createDependencyLink = async (predecessorCardId: string, successorCardId: string, depType: DependencyType = 'FS') => {
    if (!canEdit || predecessorCardId === successorCardId) return
    const beforeMap = captureCardSchedules(snapshot.cards)
    setBannerError('')
    setBusy(true)
    try {
      const res = await api<{ dependency: CardDependency; updatedCards: CardSummary[] }>(
        `api/boards/${snapshot.board.id}/dependencies`,
        {
          method: 'POST',
          body: JSON.stringify({ predecessorCardId, successorCardId, depType, lagDays: 0, autoSchedule }),
        },
      )
      await onRefresh()
      const afterCards = useStore.getState().snapshot?.cards ?? []
      const { beforeChanged, afterChanged } = diffCardSchedules(beforeMap, afterCards)
      const boardId = snapshot.board.id
      undo.push(
        createAddDependencyUndoEntry({
          label: 'Add dependency',
          initialDepId: res.dependency.id,
          predecessorCardId,
          successorCardId,
          depType,
          lagDays: 0,
          beforeChanged,
          afterChanged,
          createDep: (input) =>
            api<{ dependency: CardDependency }>(`api/boards/${boardId}/dependencies`, {
              method: 'POST',
              body: JSON.stringify({ ...input, autoSchedule: false }),
            }),
          deleteDep: async (depId) => {
            await api(`api/boards/${boardId}/dependencies/${depId}`, { method: 'DELETE' })
          },
          applySchedule: applyCardScheduleSnapshot,
        }),
      )
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const removeDependency = async (depId: string) => {
    if (!canEdit) return
    const existing = dependencies.find((d) => d.id === depId)
    setSelectedDepId(null)
    const boardId = snapshot.board.id
    await runMutation(async () => {
      await api(`api/boards/${boardId}/dependencies/${depId}`, { method: 'DELETE' })
      if (existing) {
        undo.push(
          createRemoveDependencyUndoEntry({
            label: 'Remove dependency',
            initialDepId: depId,
            predecessorCardId: existing.predecessorCardId,
            successorCardId: existing.successorCardId,
            depType: existing.depType,
            lagDays: existing.lagDays,
            createDep: (input) =>
              api<{ dependency: CardDependency }>(`api/boards/${boardId}/dependencies`, {
                method: 'POST',
                body: JSON.stringify({ ...input, autoSchedule: false }),
              }),
            deleteDep: async (id) => {
              await api(`api/boards/${boardId}/dependencies/${id}`, { method: 'DELETE' })
            },
          }),
        )
      }
    })
  }

  // Pointer drag handling for Gantt bar move, resize, and dependency linking
  useEffect(() => {
    if (!drag) return

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - drag.originX
      const deltaDays = Math.round(dx / dayPx)

      if (drag.mode === 'move') {
        const nextStart = addDays(drag.origStartDay, deltaDays)
        const nextEnd = drag.isMilestone ? nextStart : addDays(drag.origEndDay, deltaDays)
        setDrag((cur) =>
          cur ? { ...cur, currentX: ev.clientX, currentY: ev.clientY, previewStartDay: nextStart, previewEndDay: nextEnd } : null,
        )
      } else if (drag.mode === 'resize-start') {
        let nextStart = addDays(drag.origStartDay, deltaDays)
        if (nextStart > drag.origEndDay) nextStart = drag.origEndDay
        setDrag((cur) =>
          cur ? { ...cur, currentX: ev.clientX, currentY: ev.clientY, previewStartDay: nextStart } : null,
        )
      } else if (drag.mode === 'resize-end') {
        let nextEnd = addDays(drag.origEndDay, deltaDays)
        if (nextEnd < drag.origStartDay) nextEnd = drag.origStartDay
        setDrag((cur) =>
          cur ? { ...cur, currentX: ev.clientX, currentY: ev.clientY, previewEndDay: nextEnd } : null,
        )
      } else if (drag.mode === 'link') {
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
        const barEl = el?.closest('[data-pm-card-id]') as HTMLElement | null
        const targetId = barEl?.getAttribute('data-pm-card-id') ?? null
        setDrag((cur) =>
          cur
            ? {
                ...cur,
                currentX: ev.clientX,
                currentY: ev.clientY,
                targetCardId: targetId && targetId !== cur.cardId ? targetId : null,
              }
            : null,
        )
      }
    }

    const onUp = () => {
      const finalDrag = drag
      setDrag(null)
      if (finalDrag.mode === 'link') {
        if (finalDrag.targetCardId) {
          void createDependencyLink(finalDrag.cardId, finalDrag.targetCardId, 'FS')
        }
        return
      }
      if (finalDrag.previewStartDay !== finalDrag.origStartDay || finalDrag.previewEndDay !== finalDrag.origEndDay) {
        void updateCardDates(finalDrag.cardId, finalDrag.previewStartDay, finalDrag.previewEndDay, {
          isMilestone: finalDrag.isMilestone,
          label: finalDrag.mode === 'move' ? 'Move task dates' : 'Resize task',
        })
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [drag, dayPx, autoSchedule])

  // Build calendar header tiers (months top tier, ticks bottom tier)
  const { monthHeaders, bottomTicks } = useMemo(() => {
    const months: Array<{ key: string; label: string; left: number; width: number }> = []
    let curMonthKey = ''
    let curStartIdx = 0

    const pushMonth = (endIdx: number) => {
      if (!curMonthKey) return
      const d = parseDay(addDays(rangeStart, curStartIdx))
      months.push({
        key: curMonthKey,
        label: d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }),
        left: curStartIdx * dayPx,
        width: (endIdx - curStartIdx) * dayPx,
      })
    }

    for (let i = 0; i < totalDays; i++) {
      const day = addDays(rangeStart, i)
      const mk = day.slice(0, 7)
      if (mk !== curMonthKey) {
        pushMonth(i)
        curMonthKey = mk
        curStartIdx = i
      }
    }
    pushMonth(totalDays)

    const ticks: Array<{ key: string; label: string; left: number; width: number; weekend: boolean; isToday: boolean }> = []
    if (zoom === 'day') {
      for (let i = 0; i < totalDays; i++) {
        const day = addDays(rangeStart, i)
        const d = parseDay(day)
        ticks.push({
          key: day,
          label: String(d.getDate()),
          left: i * dayPx,
          width: dayPx,
          weekend: isWeekend(day),
          isToday: day === today,
        })
      }
    } else if (zoom === 'week') {
      for (let i = 0; i < totalDays; i++) {
        const day = addDays(rangeStart, i)
        const d = parseDay(day)
        if (d.getDay() === 1 || i === 0) {
          const span = Math.min(7 - ((d.getDay() + 6) % 7), totalDays - i)
          ticks.push({
            key: day,
            label: formatShortDay(day),
            left: i * dayPx,
            width: Math.max(1, span) * dayPx,
            weekend: false,
            isToday: false,
          })
        }
      }
    } else if (zoom === 'month') {
      for (let i = 0; i < totalDays; i++) {
        const day = addDays(rangeStart, i)
        const d = parseDay(day)
        if (d.getDate() === 1 || d.getDate() === 15) {
          ticks.push({
            key: day,
            label: String(d.getDate()),
            left: i * dayPx,
            width: 14 * dayPx,
            weekend: false,
            isToday: false,
          })
        }
      }
    } else {
      // quarter: show month abbreviations on bottom tier
      for (const m of months) {
        ticks.push({
          key: m.key + '-q',
          label: m.label.split(' ')[0],
          left: m.left,
          width: m.width,
          weekend: false,
          isToday: false,
        })
      }
    }
    return { monthHeaders: months, bottomTicks: ticks }
  }, [rangeStart, totalDays, dayPx, zoom, today])

  // Weekend column bands for day/week zoom
  const weekendBands = useMemo(() => {
    if (zoom !== 'day' && zoom !== 'week') return []
    const bands: Array<{ key: string; left: number; width: number }> = []
    for (let i = 0; i < totalDays; i++) {
      const day = addDays(rangeStart, i)
      if (isWeekend(day)) {
        bands.push({ key: day, left: i * dayPx, width: dayPx })
      }
    }
    return bands
  }, [rangeStart, totalDays, dayPx, zoom])

  // Helper to get effective rendered bar coordinates for any card (respecting active drag preview)
  const barGeometry = useCallback(
    (cardId: string) => {
      const idx = visibleRowIndex.get(cardId)
      if (idx === undefined) return null
      const info = rollups.get(cardId)
      if (!info) return null
      const activeDrag = drag && drag.cardId === cardId && drag.mode !== 'link' ? drag : null
      const startDay = activeDrag ? activeDrag.previewStartDay : info.startDay
      const endDay = activeDrag ? activeDrag.previewEndDay : info.endDay
      if (!startDay || !endDay) return null
      const left = dayDiff(rangeStart, startDay) * dayPx
      const spanDays = info.isMilestone ? 1 : Math.max(1, dayDiff(startDay, endDay) + 1)
      const width = info.isMilestone ? Math.max(16, dayPx) : Math.max(12, spanDays * dayPx)
      const centerY = idx * ROW_HEIGHT + ROW_HEIGHT / 2
      return {
        rowIdx: idx,
        left,
        right: info.isMilestone ? left + dayPx / 2 + 8 : left + width,
        anchorLeft: info.isMilestone ? left + dayPx / 2 - 8 : left,
        anchorRight: info.isMilestone ? left + dayPx / 2 + 8 : left + width,
        width,
        centerY,
        startDay,
        endDay,
        info,
      }
    },
    [visibleRowIndex, rollups, drag, rangeStart, dayPx],
  )

  // Compute SVG dependency arrow paths
  const arrowPaths = useMemo(() => {
    const paths: Array<{
      dep: CardDependency
      d: string
      critical: boolean
      midX: number
      midY: number
    }> = []

    for (const dep of dependencies) {
      const from = barGeometry(dep.predecessorCardId)
      const to = barGeometry(dep.successorCardId)
      if (!from || !to) continue

      const x1 = dep.depType === 'SS' || dep.depType === 'SF' ? from.anchorLeft : from.anchorRight
      const y1 = from.centerY
      const x2 = dep.depType === 'FF' || dep.depType === 'SF' ? to.anchorRight : to.anchorLeft
      const y2 = to.centerY

      const dirOut = dep.depType === 'SS' || dep.depType === 'SF' ? -1 : 1
      const dirIn = dep.depType === 'FF' || dep.depType === 'SF' ? 1 : -1
      const stub = 12
      const startElbowX = x1 + dirOut * stub
      const endElbowX = x2 + dirIn * stub

      let d: string
      let midX: number
      let midY: number

      const simpleForward = dirOut === 1 && dirIn === -1 && x2 >= x1 + stub * 2
      if (simpleForward) {
        const elbowX = Math.max(startElbowX, x2 - stub)
        d = `M ${x1} ${y1} H ${elbowX} V ${y2} H ${x2}`
        midX = elbowX
        midY = (y1 + y2) / 2
      } else {
        const midRowY = y1 < y2 ? y1 + ROW_HEIGHT / 2 : y1 - ROW_HEIGHT / 2
        d = `M ${x1} ${y1} H ${startElbowX} V ${midRowY} H ${endElbowX} V ${y2} H ${x2}`
        midX = (startElbowX + endElbowX) / 2
        midY = midRowY
      }

      paths.push({
        dep,
        d,
        critical: showCriticalPath && cpm.criticalDepIds.has(dep.id),
        midX,
        midY,
      })
    }
    return paths
  }, [dependencies, barGeometry, showCriticalPath, cpm.criticalDepIds])

  const selectedDep = useMemo(
    () => (selectedDepId ? dependencies.find((d) => d.id === selectedDepId) ?? null : null),
    [selectedDepId, dependencies],
  )

  const hasAnyParents = useMemo(() => allRows.some((r) => r.hasChildren), [allRows])
  const allCollapsed = hasAnyParents && allRows.filter((r) => r.hasChildren).every((r) => collapsedIds.has(r.card.id))

  const toggleExpandAll = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set())
    } else {
      setCollapsedIds(new Set(allRows.filter((r) => r.hasChildren).map((r) => r.card.id)))
    }
  }

  const toggleCollapse = (cardId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(cardId)) next.delete(cardId)
      else next.add(cardId)
      return next
    })
  }

  const barColorFor = (card: CardSummary, isCritical: boolean): string => {
    if (isCritical) return '#dc2626'
    const list = listsById.get(card.listId)
    if (list?.color) return list.color
    const firstLabel = card.labelIds.map((id) => labels.get(id)).find(Boolean)
    if (firstLabel?.color) return firstLabel.color
    return 'var(--accent)'
  }

  const saveBaseline = async () => {
    setBusy(true)
    setBannerError('')
    try {
      const res = await api<{ baseline: BoardBaseline }>(`api/boards/${encodeURIComponent(snapshot.board.id)}/baselines`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setBaselines((prev) => [res.baseline, ...prev])
      setActiveBaselineId(res.baseline.id)
      showToast({ text: `Saved baseline "${res.baseline.name}"` })
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const deleteActiveBaseline = async () => {
    if (!activeBaseline) return
    setBusy(true)
    try {
      await api(`api/baselines/${encodeURIComponent(activeBaseline.id)}`, { method: 'DELETE' })
      setBaselines((prev) => prev.filter((b) => b.id !== activeBaseline.id))
      setActiveBaselineId('')
      showToast({ text: `Deleted baseline "${activeBaseline.name}"` })
    } catch (err) {
      setBannerError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const runScheduleRepair = async () => {
    setRepairLoading(true)
    setRepairError('')
    try {
      const res = await api<ScheduleRepairProposal>(`api/boards/${encodeURIComponent(snapshot.board.id)}/ai/schedule-repair`, {
        method: 'POST',
        body: JSON.stringify({ prompt: repairPrompt.trim() || undefined, baselineId: activeBaselineId || undefined }),
      })
      setRepairProposal(res)
    } catch (err) {
      setRepairError(messageOf(err))
    } finally {
      setRepairLoading(false)
    }
  }

  const applyRepairOption = async (opt: ScheduleRepairOption) => {
    if (opt.changes.length === 0) return
    setBusy(true)
    setRepairError('')
    try {
      const before = captureCardSchedules(snapshot.cards)
      await api(`api/boards/${encodeURIComponent(snapshot.board.id)}/timeline/apply-schedule`, {
        method: 'POST',
        body: JSON.stringify({ changes: opt.changes }),
      })
      const afterCards = snapshot.cards.map((c) => {
        const ch = opt.changes.find((x) => x.cardId === c.id)
        if (!ch) return c
        return {
          ...c,
          startAt: ch.startAt !== undefined ? ch.startAt : c.startAt,
          dueAt: ch.dueAt !== undefined ? ch.dueAt : c.dueAt,
        }
      })
      const { beforeChanged, afterChanged } = diffCardSchedules(before, afterCards)
      if (beforeChanged.length > 0) {
        undo.push(
          createMultiCardScheduleUndoEntry({
            label: `Apply: ${opt.title}`,
            beforeChanged,
            afterChanged,
            applySchedule: applyCardScheduleSnapshot,
          }),
        )
      }
      setRepairOpen(false)
      showToast({ text: `Applied "${opt.title}" (${opt.changes.length} tasks updated)` })
      await onRefresh()
    } catch (err) {
      setRepairError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

    const bodyHeight = Math.max(ROW_HEIGHT * 6, (visibleRows.length + (canEdit ? 1 : 0)) * ROW_HEIGHT)

  return (
    <div className="pm-timeline" data-pm-timeline="true">
      {/* Toolbar */}
      <div className="pm-toolbar" role="toolbar" aria-label="Project timeline controls">
        <div className="pm-toolbar-group">
          {canEdit && openLists.length > 0 && (
            <>
              <button
                type="button"
                className="primary pm-btn"
                disabled={busy}
                onClick={() => void addTask({ focusRename: true })}
              >
                + Add task
              </button>
              <button
                type="button"
                className="pm-btn"
                disabled={busy}
                onClick={() => void addTask({ isMilestone: true, focusRename: true })}
                title="Add a 0-day milestone diamond"
              >
                ◆ Add milestone
              </button>
              <AiPmBuilderButton open={aiBuilderOpen} onClick={() => setAiBuilderOpen((v) => !v)} variant="pm" />
            </>
          )}
          {canEdit && (
            <div className="pm-undo-group" role="group" aria-label="Undo and redo">
              <button
                type="button"
                className="pm-btn pm-undo-btn"
                disabled={!undo.canUndo || undo.busy || busy}
                onClick={() => void undo.undo()}
                title={undo.undoLabel ? `Undo: ${undo.undoLabel} (Ctrl+Z)` : 'Nothing to undo (Ctrl+Z)'}
                aria-label={undo.undoLabel ? `Undo: ${undo.undoLabel}` : 'Undo'}
                data-testid="timeline-undo-btn"
              >
                ↶ Undo
              </button>
              <button
                type="button"
                className="pm-btn pm-undo-btn"
                disabled={!undo.canRedo || undo.busy || busy}
                onClick={() => void undo.redo()}
                title={undo.redoLabel ? `Redo: ${undo.redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo (Ctrl+Shift+Z)'}
                aria-label={undo.redoLabel ? `Redo: ${undo.redoLabel}` : 'Redo'}
                data-testid="timeline-redo-btn"
              >
                ↷ Redo
              </button>
            </div>
          )}
          {hasAnyParents && (
            <button type="button" className="pm-btn" onClick={toggleExpandAll}>
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
        </div>

        <div className="pm-toolbar-group">
          <div className="cal-seg" role="group" aria-label="Timeline zoom">
            {(['day', 'week', 'month', 'quarter'] as const).map((z) => (
              <button
                key={z}
                type="button"
                className={zoom === z ? 'on' : undefined}
                onClick={() => setZoom(z)}
              >
                {z[0].toUpperCase() + z.slice(1)}
              </button>
            ))}
          </div>

          <button type="button" className="pm-btn" onClick={scrollToToday}>
            Today
          </button>

          <button
            type="button"
            className={showCriticalPath ? 'pm-btn pm-btn-critical on' : 'pm-btn'}
            aria-pressed={showCriticalPath}
            onClick={() => setShowCriticalPath((v) => !v)}
            title="Highlight zero-slack critical path tasks and dependency links"
          >
            Critical Path{showCriticalPath && cpm.criticalTaskIds.size > 0 ? ` (${cpm.criticalTaskIds.size} · ${cpm.projectDurationDays}d)` : ''}
          </button>

          {canEdit && (
            <button
              type="button"
              className="pm-btn"
              disabled={busy}
              onClick={() => void saveBaseline()}
              title="Snapshot current start and due dates as a Gantt baseline"
            >
              Save Baseline
            </button>
          )}

          {baselines.length > 0 && (
            <div className="pm-baseline-select-wrap">
              <select
                aria-label="Compare against baseline"
                className="cal-select"
                value={activeBaselineId}
                onChange={(e) => setActiveBaselineId(e.target.value)}
              >
                <option value="">No baseline</option>
                {baselines.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              {activeBaseline && (
                <>
                  <button type="button" className="pm-btn" onClick={() => setActiveBaselineId('')} title="Hide baseline overlay">
                    Clear
                  </button>
                  {canEdit && (
                    <button type="button" className="pm-btn" disabled={busy} onClick={() => void deleteActiveBaseline()} title="Delete selected baseline">
                      ×
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {canEdit && (
            <button
              type="button"
              className="pm-btn"
              onClick={() => {
                setRepairOpen(true)
                if (!repairProposal) void runScheduleRepair()
              }}
              title="Analyze critical path and overdue tasks for schedule recovery options"
            >
              Repair Schedule
            </button>
          )}

          <button
            type="button"
            className={autoSchedule ? 'pm-btn pm-btn-auto on' : 'pm-btn'}
            aria-pressed={autoSchedule}
            onClick={() => setAutoSchedule((v) => !v)}
            title="Automatically shift dependent tasks forward when a predecessor moves"
          >
            Auto-schedule: {autoSchedule ? 'On' : 'Off'}
          </button>

          <ColumnsMenu specs={TIMELINE_COLUMNS} layout={columns} variant="pm" />

          <select
            aria-label="Filter timeline by list"
            className="cal-select"
            value={listFilter}
            onChange={(e) => setListFilter(e.target.value)}
          >
            <option value="">All lists</option>
            {openLists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {bannerError && (
        <div className="pm-error-banner" role="alert">
          <span>{bannerError}</span>
          <button type="button" className="ghost" onClick={() => setBannerError('')}>
            Dismiss
          </button>
        </div>
      )}

      {/* Split-pane Grid + Splitter + Gantt */}
      <div className="pm-split">
        {/* LEFT: Spreadsheet Grid */}
        <div
          ref={gridPaneRef}
          className="pm-grid-pane"
          style={{ width: splitWidth }}
          onScroll={handleGridScroll}
        >
          <div className="pm-grid-table" style={{ width: gridTotalWidth, minWidth: gridTotalWidth }}>
            <div className="pm-grid-head" style={{ height: HEADER_HEIGHT, gridTemplateColumns }}>
              {TIMELINE_COLUMNS.map((spec) => (
                <ColumnHeader
                  key={spec.id}
                  spec={spec}
                  layout={columns}
                  measureRoot={measureGrid}
                  cellSelector={`.pm-grid-body .pm-cell[data-col="${spec.id}"]`}
                  className={`pm-cell pm-col-${spec.id === 'start' || spec.id === 'end' ? 'date' : spec.id}`}
                />
              ))}
            </div>

            <div className="pm-grid-body">
              {visibleRows.map((row, rowIdx) => {
                const { card } = row
                const info = rollups.get(card.id)!
                const isCritical = showCriticalPath && cpm.criticalTaskIds.has(card.id)
                const incomingDeps = depsBySuccessor.get(card.id) ?? []
                const formattedPreds = formatPredecessors(incomingDeps, rowNumberByCardId)
                const predValue = card.id in predDrafts ? predDrafts[card.id] : formattedPreds
                const predError = predErrors[card.id]
                const list = listsById.get(card.listId)
                const canIndent =
                  canEdit &&
                  rowIdx > 0 &&
                  visibleRows
                    .slice(0, rowIdx)
                    .reverse()
                    .some((prev, i, arr) => {
                      if (prev.depth < row.depth) return false
                      if (prev.depth === row.depth) return arr.slice(0, i).every((x) => x.depth > row.depth)
                      return false
                    })
                const canOutdent = canEdit && !!row.parentId

                return (
                  <div
                    key={card.id}
                    className={[
                      'pm-grid-row',
                      row.isSummary ? 'summary' : '',
                      info.isMilestone ? 'milestone' : '',
                      isCritical ? 'critical' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ height: ROW_HEIGHT, gridTemplateColumns }}
                    data-pm-row={card.id}
                  >
                    {/* Row # */}
                    <div className="pm-cell pm-col-num" data-col="num">{row.rowNumber}</div>

                    {/* Task Name + Tree + Inline Actions */}
                    <div className="pm-cell pm-col-name" data-col="name">
                      <div className="pm-name-inner" style={{ paddingLeft: row.depth * 18 }}>
                        {row.depth > 0 && <span className="pm-tree-guide" aria-hidden="true" />}
                        {row.hasChildren ? (
                          <button
                            type="button"
                            className="pm-chevron"
                            aria-label={collapsedIds.has(card.id) ? 'Expand subtasks' : 'Collapse subtasks'}
                            onClick={() => toggleCollapse(card.id)}
                          >
                            {collapsedIds.has(card.id) ? '▸' : '▾'}
                          </button>
                        ) : (
                          <span className="pm-chevron-spacer" />
                        )}

                        {info.isMilestone && (
                          <span className="pm-milestone-glyph" title="Milestone" aria-hidden="true">
                            ◆
                          </span>
                        )}

                        {editingTitleId === card.id ? (
                          <input
                            className="pm-inline-title"
                            autoFocus
                            value={editingTitleValue}
                            onChange={(e) => setEditingTitleValue(e.target.value)}
                            onBlur={() => void saveTitle(card)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void saveTitle(card)
                              if (e.key === 'Escape') setEditingTitleId(null)
                            }}
                          />
                        ) : (
                          <span
                            className="pm-title-text"
                            title={card.title}
                            onDoubleClick={() => {
                              if (!canEdit) return
                              setEditingTitleId(card.id)
                              setEditingTitleValue(card.title)
                            }}
                          >
                            {card.title}
                          </span>
                        )}

                        <span className="pm-row-actions">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                className="pm-row-act"
                                title="Insert row below"
                                aria-label={`Insert row below ${card.title}`}
                                onClick={() =>
                                  void addTask({
                                    parentCardId: row.parentId,
                                    insertAfterCardId: card.id,
                                    focusRename: true,
                                  })
                                }
                              >
                                +
                              </button>
                              <button
                                type="button"
                                className="pm-row-act"
                                title="Indent task (make subtask)"
                                aria-label={`Indent ${card.title}`}
                                disabled={!canIndent}
                                onClick={() => void indentRow(row)}
                              >
                                →
                              </button>
                              <button
                                type="button"
                                className="pm-row-act"
                                title="Outdent task"
                                aria-label={`Outdent ${card.title}`}
                                disabled={!canOutdent}
                                onClick={() => void outdentRow(row)}
                              >
                                ←
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="pm-row-act"
                            title="Open card details"
                            aria-label={`Open card ${card.title}`}
                            onClick={() => onOpenCard(card.id)}
                          >
                            ↗
                          </button>
                        </span>
                      </div>
                    </div>

                    {/* List / Status */}
                    <div className={columns.isCollapsed('list') ? 'pm-cell pm-col-list col-collapsed-cell' : 'pm-cell pm-col-list'} data-col="list">
                      {canEdit ? (
                        <div className="pm-list-pill">
                          <span
                            className="pm-list-dot"
                            style={{ background: list?.color || 'var(--accent)' }}
                            aria-hidden="true"
                          />
                          <select
                            aria-label={`List for ${card.title}`}
                            className="pm-list-select"
                            value={card.listId}
                            onChange={(e) => void moveCardToList(card, e.target.value)}
                          >
                            {openLists.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <span className="pm-list-readonly">{list?.title ?? '—'}</span>
                      )}
                    </div>

                    {/* Assignee */}
                    <div className={columns.isCollapsed('who') ? 'pm-cell pm-col-who col-collapsed-cell' : 'pm-cell pm-col-who'} data-col="who">
                      {(
                        <AssigneeCell
                          cardId={card.id}
                          cardTitle={card.title}
                          memberIds={card.memberIds}
                          members={assignableMembers}
                          people={people}
                          canEdit={canEdit}
                          onChange={changeAssignees}
                        />
                      )}
                    </div>

                    {/* Start date */}
                    <div className={columns.isCollapsed('start') ? 'pm-cell pm-col-date col-collapsed-cell' : 'pm-cell pm-col-date'} data-col="start">
                      {row.isSummary || !canEdit ? (
                        <span className="pm-date-ro">{info.startDay ? formatShortDay(info.startDay) : '—'}</span>
                      ) : (
                        <input
                          type="date"
                          aria-label={`Start date for ${card.title}`}
                          className="pm-date-input"
                          value={info.startDay ?? ''}
                          onChange={(e) => {
                            const val = e.target.value || null
                            const end = info.isMilestone ? val : info.endDay && val && info.endDay < val ? val : info.endDay ?? val
                            void updateCardDates(card.id, val, end, { isMilestone: info.isMilestone })
                          }}
                        />
                      )}
                    </div>

                    {/* End date */}
                    <div className={columns.isCollapsed('end') ? 'pm-cell pm-col-date col-collapsed-cell' : 'pm-cell pm-col-date'} data-col="end">
                      {row.isSummary || !canEdit ? (
                        <span className="pm-date-ro">{info.endDay ? formatShortDay(info.endDay) : '—'}</span>
                      ) : (
                        <input
                          type="date"
                          aria-label={`End date for ${card.title}`}
                          className="pm-date-input"
                          value={info.endDay ?? ''}
                          onChange={(e) => {
                            const val = e.target.value || null
                            const start = info.isMilestone ? val : info.startDay && val && info.startDay > val ? val : info.startDay ?? val
                            void updateCardDates(card.id, start, val, { isMilestone: info.isMilestone })
                          }}
                        />
                      )}
                    </div>

                    {/* Duration */}
                    <div className={columns.isCollapsed('dur') ? 'pm-cell pm-col-dur col-collapsed-cell' : 'pm-cell pm-col-dur'} data-col="dur">
                      {row.isSummary || !canEdit ? (
                        <span className="pm-num-ro">
                          {info.durationDays !== null ? `${info.durationDays}d` : '—'}
                        </span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={3650}
                          aria-label={`Duration in days for ${card.title}`}
                          className="pm-num-input"
                          defaultValue={info.durationDays ?? ''}
                          key={`dur-${card.id}-${info.durationDays ?? 'x'}`}
                          onBlur={(e) => {
                            if (e.target.value !== '' && Number(e.target.value) !== info.durationDays) {
                              void updateDuration(card, info, e.target.value)
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          }}
                        />
                      )}
                    </div>

                    {/* % Complete */}
                    <div className={columns.isCollapsed('pct') ? 'pm-cell pm-col-pct col-collapsed-cell' : 'pm-cell pm-col-pct'} data-col="pct">
                      <div className="pm-pct-wrap">
                        {row.isSummary || !canEdit ? (
                          <span className="pm-num-ro">{info.percentComplete}%</span>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            max={100}
                            aria-label={`Percent complete for ${card.title}`}
                            className="pm-num-input"
                            defaultValue={info.percentComplete}
                            key={`pct-${card.id}-${info.percentComplete}`}
                            onBlur={(e) => {
                              const v = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)))
                              if (v !== info.percentComplete) void updatePercentComplete(card, String(v))
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                            }}
                          />
                        )}
                        <div className="pm-pct-bar" aria-hidden="true">
                          <div className="pm-pct-fill" style={{ width: `${info.percentComplete}%` }} />
                        </div>
                      </div>
                    </div>

                    {/* Predecessors */}
                    <div className={columns.isCollapsed('pred') ? 'pm-cell pm-col-pred col-collapsed-cell' : 'pm-cell pm-col-pred'} data-col="pred">
                      {row.isSummary || !canEdit ? (
                        <span className="pm-pred-ro">{formattedPreds || '—'}</span>
                      ) : (
                        <input
                          type="text"
                          aria-label={`Predecessors for ${card.title}`}
                          className={predError ? 'pm-pred-input invalid' : 'pm-pred-input'}
                          placeholder="e.g. 2FS+1d"
                          title={predError || 'Row numbers & links: e.g. 2, 2FS+2d, 3SS-1d'}
                          value={predValue}
                          onChange={(e) =>
                            setPredDrafts((prev) => ({ ...prev, [card.id]: e.target.value }))
                          }
                          onBlur={(e) => {
                            if (e.target.value.trim() !== formattedPreds.trim()) {
                              void commitPredecessors(card.id, e.target.value)
                            } else {
                              setPredDrafts((prev) => {
                                const next = { ...prev }
                                delete next[card.id]
                                return next
                              })
                              setPredErrors((prev) => {
                                const next = { ...prev }
                                delete next[card.id]
                                return next
                              })
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                            if (e.key === 'Escape') {
                              setPredDrafts((prev) => {
                                const next = { ...prev }
                                delete next[card.id]
                                return next
                              })
                              setPredErrors((prev) => {
                                const next = { ...prev }
                                delete next[card.id]
                                return next
                              })
                            }
                          }}
                        />
                      )}
                    </div>
                  </div>
                )
              })}

              {/* Bottom spreadsheet-style "+ Add new task..." row */}
              {canEdit && openLists.length > 0 && (
                <div className="pm-grid-row pm-add-row" style={{ height: ROW_HEIGHT, gridTemplateColumns }}>
                  <div className="pm-cell pm-col-num" data-col="num">+</div>
                  <div className="pm-cell pm-add-cell" style={{ gridColumn: '2 / -1' }}>
                    <input
                      ref={quickInputRef}
                      type="text"
                      aria-label="Add new task row"
                      className="pm-quick-add-input"
                      placeholder="+ Add new task… (Enter to create)"
                      value={quickTitle}
                      onChange={(e) => setQuickTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleQuickAddSubmit()
                        }
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Resizable Vertical Splitter */}
        <div
          className="pm-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize task grid and Gantt chart"
          onMouseDown={startSplitterDrag}
        />

        {/* RIGHT: Interactive Gantt Chart */}
        <div ref={ganttPaneRef} className="pm-gantt-pane" onScroll={handleGanttScroll}>
          <div className="pm-gantt-canvas" style={{ width: timelineWidth }}>
            {/* Sticky 2-tier calendar header */}
            <div className="pm-gantt-head" style={{ height: HEADER_HEIGHT, width: timelineWidth }}>
              <div className="pm-gantt-months">
                {monthHeaders.map((m) => (
                  <div
                    key={m.key}
                    className="pm-month-cell"
                    style={{ left: m.left, width: m.width }}
                  >
                    {m.label}
                  </div>
                ))}
              </div>
              <div className="pm-gantt-ticks">
                {bottomTicks.map((t) => (
                  <div
                    key={t.key}
                    className={['pm-tick-cell', t.weekend ? 'wknd' : '', t.isToday ? 'today' : '']
                      .filter(Boolean)
                      .join(' ')}
                    style={{ left: t.left, width: t.width }}
                  >
                    {t.label}
                  </div>
                ))}
              </div>
            </div>

            {/* Gantt Body */}
            <div className="pm-gantt-body" style={{ height: bodyHeight, width: timelineWidth }}>
              {/* Weekend shaded bands */}
              {weekendBands.map((b) => (
                <div
                  key={b.key}
                  className="pm-wknd-band"
                  style={{ left: b.left, width: b.width, height: bodyHeight }}
                />
              ))}

              {/* Vertical Today Line */}
              <div
                className="pm-today-line"
                style={{ left: todayOffset + dayPx / 2, height: bodyHeight }}
                title={`Today (${formatShortDay(today)})`}
              />

              {/* Horizontal Row Tracks */}
              {visibleRows.map((row, idx) => {
                const { card } = row
                const info = rollups.get(card.id)!
                const geom = barGeometry(card.id)
                const isCritical = showCriticalPath && cpm.criticalTaskIds.has(card.id)
                const color = barColorFor(card, isCritical)
                const isLinkTarget = drag?.mode === 'link' && drag.targetCardId === card.id

                return (
                  <div
                    key={card.id}
                    className={[
                      'pm-gantt-row',
                      row.isSummary ? 'summary' : '',
                      isLinkTarget ? 'link-target' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ top: idx * ROW_HEIGHT, height: ROW_HEIGHT, width: timelineWidth }}
                    onClick={(e) => {
                      // Click-to-schedule for undated leaf tasks
                      if (!canEdit || row.isSummary || geom) return
                      const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
                      const clickX = e.clientX - rect.left
                      const dayIdx = Math.max(0, Math.floor(clickX / dayPx))
                      const clickedDay = addDays(rangeStart, dayIdx)
                      const endDay = info.isMilestone ? clickedDay : addDays(clickedDay, 2)
                      void updateCardDates(card.id, clickedDay, endDay, { isMilestone: info.isMilestone, label: 'Schedule task' })
                    }}
                  >
                    {(() => {
                      const base = baselineByCard.get(card.id)
                      if (!base) return null
                      const bStart = localDay(base.startAt) ?? localDay(base.dueAt)
                      const bEnd = localDay(base.dueAt) ?? localDay(base.startAt)
                      if (!bStart || !bEnd) return null
                      const bLeft = dayDiff(rangeStart, bStart) * dayPx
                      const bWidth = Math.max(8, (dayDiff(bStart, bEnd) + 1) * dayPx)
                      const curEnd = geom?.endDay ?? localDay(card.dueAt) ?? localDay(card.startAt)
                      const slip = curEnd ? dayDiff(bEnd, curEnd) : 0
                      return (
                        <>
                          <div
                            className="pm-baseline-bar"
                            style={{ left: bLeft, width: bWidth }}
                            title={`Baseline (${activeBaseline?.name}): ${formatShortDay(bStart)} → ${formatShortDay(bEnd)}`}
                          />
                          {geom && slip !== 0 && (
                            <span
                              className={slip > 0 ? 'pm-slip-badge late' : 'pm-slip-badge early'}
                              style={{ left: geom.left + geom.width + 6 }}
                              title={`${slip > 0 ? 'Slipped' : 'Ahead by'} ${Math.abs(slip)}d vs baseline`}
                            >
                              {slip > 0 ? `+${slip}d` : `${slip}d`}
                            </span>
                          )}
                        </>
                      )
                    })()}
                    {!geom ? (
                      canEdit && !row.isSummary ? (
                        <span className="pm-unscheduled-hint">Click timeline to schedule</span>
                      ) : null
                    ) : row.isSummary ? (
                      /*  Summary Bracket Bar */
                      <div
                        className={isCritical ? 'pm-summary-bar critical' : 'pm-summary-bar'}
                        data-pm-card-id={card.id}
                        style={{ left: geom.left, width: geom.width }}
                        title={`${card.title}: ${formatShortDay(geom.startDay)} → ${formatShortDay(geom.endDay)} (${info.percentComplete}%)`}
                        onDoubleClick={() => onOpenCard(card.id)}
                      >
                        <div className="pm-summary-track">
                          <div className="pm-summary-fill" style={{ width: `${info.percentComplete}%` }} />
                        </div>
                        <span className="pm-summary-cap left" />
                        <span className="pm-summary-cap right" />
                        <span className="pm-bar-label outside">
                          {card.title} ({info.percentComplete}%)
                        </span>
                      </div>
                    ) : info.isMilestone ? (
                      /* Diamond Milestone Marker */
                      <div
                        className={isCritical ? 'pm-milestone-bar critical' : 'pm-milestone-bar'}
                        data-pm-card-id={card.id}
                        style={{ left: geom.left + dayPx / 2 }}
                        title={`◆ ${card.title} (${formatShortDay(geom.startDay)})`}
                        onDoubleClick={() => onOpenCard(card.id)}
                        onMouseDown={(e) => {
                          if (!canEdit || (e.target as HTMLElement).closest('.pm-link-dot')) return
                          e.preventDefault()
                          setDrag({
                            mode: 'move',
                            cardId: card.id,
                            originX: e.clientX,
                            originY: e.clientY,
                            currentX: e.clientX,
                            currentY: e.clientY,
                            origStartDay: geom.startDay,
                            origEndDay: geom.endDay,
                            isMilestone: true,
                            previewStartDay: geom.startDay,
                            previewEndDay: geom.endDay,
                            targetCardId: null,
                          })
                        }}
                      >
                        <div className="pm-diamond" style={{ background: isCritical ? '#dc2626' : color }} />
                        <span className="pm-bar-label outside">{card.title}</span>
                        {canEdit && (
                          <button
                            type="button"
                            className="pm-link-dot"
                            title="Drag to another task to create a dependency"
                            aria-label={`Link dependency from ${card.title}`}
                            onMouseDown={(e) => {
                              e.stopPropagation()
                              e.preventDefault()
                              setDrag({
                                mode: 'link',
                                cardId: card.id,
                                originX: e.clientX,
                                originY: e.clientY,
                                currentX: e.clientX,
                                currentY: e.clientY,
                                origStartDay: geom.startDay,
                                origEndDay: geom.endDay,
                                isMilestone: true,
                                previewStartDay: geom.startDay,
                                previewEndDay: geom.endDay,
                                targetCardId: null,
                              })
                            }}
                          />
                        )}
                      </div>
                    ) : (
                      /* Interactive Leaf Task Bar */
                      <div
                        className={[
                          'pm-task-bar',
                          isCritical ? 'critical' : '',
                          drag?.cardId === card.id && drag.mode !== 'link' ? 'dragging' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-pm-card-id={card.id}
                        style={{ left: geom.left, width: geom.width, background: color }}
                        title={`${card.title}: ${formatShortDay(geom.startDay)} → ${formatShortDay(geom.endDay)} (${info.durationDays ?? 1}d, ${info.percentComplete}%)`}
                        onDoubleClick={() => onOpenCard(card.id)}
                        onMouseDown={(e) => {
                          if (!canEdit) return
                          const target = e.target as HTMLElement
                          if (target.closest('.pm-link-dot') || target.closest('.pm-bar-handle')) return
                          e.preventDefault()
                          setDrag({
                            mode: 'move',
                            cardId: card.id,
                            originX: e.clientX,
                            originY: e.clientY,
                            currentX: e.clientX,
                            currentY: e.clientY,
                            origStartDay: geom.startDay,
                            origEndDay: geom.endDay,
                            isMilestone: false,
                            previewStartDay: geom.startDay,
                            previewEndDay: geom.endDay,
                            targetCardId: null,
                          })
                        }}
                      >
                        <div className="pm-task-progress" style={{ width: `${info.percentComplete}%` }} />
                        <span className="pm-bar-label">
                          {card.title}
                        </span>

                        {canEdit && (
                          <>
                            <div
                              className="pm-bar-handle left"
                              title="Drag to change start date"
                              onMouseDown={(e) => {
                                e.stopPropagation()
                                e.preventDefault()
                                setDrag({
                                  mode: 'resize-start',
                                  cardId: card.id,
                                  originX: e.clientX,
                                  originY: e.clientY,
                                  currentX: e.clientX,
                                  currentY: e.clientY,
                                  origStartDay: geom.startDay,
                                  origEndDay: geom.endDay,
                                  isMilestone: false,
                                  previewStartDay: geom.startDay,
                                  previewEndDay: geom.endDay,
                                  targetCardId: null,
                                })
                              }}
                            />
                            <div
                              className="pm-bar-handle right"
                              title="Drag to change end date"
                              onMouseDown={(e) => {
                                e.stopPropagation()
                                e.preventDefault()
                                setDrag({
                                  mode: 'resize-end',
                                  cardId: card.id,
                                  originX: e.clientX,
                                  originY: e.clientY,
                                  currentX: e.clientX,
                                  currentY: e.clientY,
                                  origStartDay: geom.startDay,
                                  origEndDay: geom.endDay,
                                  isMilestone: false,
                                  previewStartDay: geom.startDay,
                                  previewEndDay: geom.endDay,
                                  targetCardId: null,
                                })
                              }}
                            />
                            <button
                              type="button"
                              className="pm-link-dot"
                              title="Drag to another task bar to create a dependency"
                              aria-label={`Link dependency from ${card.title}`}
                              onMouseDown={(e) => {
                                e.stopPropagation()
                                e.preventDefault()
                                setDrag({
                                  mode: 'link',
                                  cardId: card.id,
                                  originX: e.clientX,
                                  originY: e.clientY,
                                  currentX: e.clientX,
                                  currentY: e.clientY,
                                  origStartDay: geom.startDay,
                                  origEndDay: geom.endDay,
                                  isMilestone: false,
                                  previewStartDay: geom.startDay,
                                  previewEndDay: geom.endDay,
                                  targetCardId: null,
                                })
                              }}
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}

              {/* SVG Dependency Arrows Layer */}
              <svg
                className="pm-arrows-svg"
                width={timelineWidth}
                height={bodyHeight}
                aria-label="Task dependency arrows"
              >
                <defs>
                  <marker
                    id="pm-arrow-head"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--pm-arrow-color, #64748b)" />
                  </marker>
                  <marker
                    id="pm-arrow-head-critical"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 1 L 9 5 L 0 9 z" fill="#dc2626" />
                  </marker>
                </defs>

                {arrowPaths.map(({ dep, d, critical }) => (
                  <g
                    key={dep.id}
                    className={critical ? 'pm-arrow-group critical' : 'pm-arrow-group'}
                    data-pm-dep-id={dep.id}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSelectedDepId(dep.id === selectedDepId ? null : dep.id)
                    }}
                  >
                    <path d={d} className="pm-arrow-hit" />
                    <path
                      d={d}
                      className={critical ? 'pm-arrow-path critical' : 'pm-arrow-path'}
                      markerEnd={critical ? 'url(#pm-arrow-head-critical)' : 'url(#pm-arrow-head)'}
                    />
                  </g>
                ))}
              </svg>
            </div>
          </div>
        </div>
      </div>

      {/* Live drag date tooltip */}
      {drag && drag.mode !== 'link' && (
        <div
          className="pm-drag-tooltip"
          style={{ left: drag.currentX + 14, top: drag.currentY - 34 }}
        >
          {drag.isMilestone
            ? `◆ ${formatShortDay(drag.previewStartDay)}`
            : `${formatShortDay(drag.previewStartDay)} → ${formatShortDay(drag.previewEndDay)} (${Math.max(1, dayDiff(drag.previewStartDay, drag.previewEndDay) + 1)}d)`}
        </div>
      )}

      {/* Selected dependency inspector popover */}
      {selectedDep && (
        <div className="pm-dep-popover" role="dialog" aria-label="Dependency details">
          <div>
            <strong>Dependency:</strong>{' '}
            #{rowNumberByCardId.get(selectedDep.predecessorCardId) ?? '?'} → #
            {rowNumberByCardId.get(selectedDep.successorCardId) ?? '?'}{' '}
            <span className="pm-dep-badge">
              {selectedDep.depType}
              {selectedDep.lagDays > 0 ? `+${selectedDep.lagDays}d` : selectedDep.lagDays < 0 ? `${selectedDep.lagDays}d` : ''}
            </span>
          </div>
          <div className="pm-dep-actions">
            {canEdit && (
              <button type="button" className="danger" onClick={() => void removeDependency(selectedDep.id)}>
                Remove
              </button>
            )}
            <button type="button" onClick={() => setSelectedDepId(null)}>
              Close
            </button>
          </div>
        </div>
      )}
      {repairOpen && canEdit && (
        <div className="backdrop" onMouseDown={() => setRepairOpen(false)}>
          <div className="dialog repair-dialog" role="dialog" aria-label="Schedule Repair" onMouseDown={(e) => e.stopPropagation()}>
            <header className="dialog-head">
              <h2>Schedule Repair</h2>
              <button type="button" className="icon-btn" onClick={() => setRepairOpen(false)} aria-label="Close">×</button>
            </header>
            <div className="dialog-body">
              <p className="muted">
                Inspect critical-path and overdue slip, then apply a recovery option atomically (with Undo support).
              </p>
              <div className="repair-prompt-row">
                <input
                  value={repairPrompt}
                  onChange={(e) => setRepairPrompt(e.target.value)}
                  placeholder="Optional goal (e.g. Protect launch date, keep QA intact)…"
                />
                <button type="button" className="primary" onClick={() => void runScheduleRepair()} disabled={repairLoading}>
                  {repairLoading ? 'Analyzing…' : 'Analyze'}
                </button>
              </div>
              {repairError && <p className="banner bad">{repairError}</p>}
              {repairProposal && (
                <div className="repair-results">
                  <div className="repair-summary-bar">
                    <span>{repairProposal.summary}</span>
                    <span className="pill">
                      {repairProposal.source === 'ai' ? 'BYOAI' : 'Heuristic'} · {repairProposal.impactDays}d slip
                    </span>
                  </div>
                  <div className="repair-options">
                    {repairProposal.options.map((opt, idx) => (
                      <div key={idx} className="repair-option-card">
                        <div className="repair-option-head">
                          <strong>{opt.title}</strong>
                          <span className="muted">{opt.changes.length} task{opt.changes.length === 1 ? '' : 's'}</span>
                        </div>
                        <p className="muted">{opt.rationale}</p>
                        {opt.changes.length > 0 && (
                          <ul className="repair-changes-list">
                            {opt.changes.slice(0, 6).map((ch) => (
                              <li key={ch.cardId}>
                                <strong>{ch.title ?? ch.cardId}</strong>:{' '}
                                {ch.startAt ? formatShortDay(localDay(ch.startAt)!) : '—'} →{' '}
                                {ch.dueAt ? formatShortDay(localDay(ch.dueAt)!) : '—'}
                              </li>
                            ))}
                            {opt.changes.length > 6 && <li className="muted">+{opt.changes.length - 6} more…</li>}
                          </ul>
                        )}
                        <button
                          type="button"
                          className="primary"
                          disabled={busy || opt.changes.length === 0}
                          onClick={() => void applyRepairOption(opt)}
                        >
                          Apply Option
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {aiBuilderOpen && canEdit && (
        <AiPmBuilderWindow
          boardId={snapshot.board.id}
          boardTitle={snapshot.board.title}
          viewLabel="Timeline"
          onClose={() => setAiBuilderOpen(false)}
          onRefresh={onRefresh}
        />
      )}
    </div>
  )
}
