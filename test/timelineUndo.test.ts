import { describe, expect, it, vi } from 'vitest'
import {
  TimelineUndoManager,
  captureCardSchedules,
  createAddDependencyUndoEntry,
  createMultiCardScheduleUndoEntry,
  createRemoveDependencyUndoEntry,
  diffCardSchedules,
  isEditableTarget,
  type CardScheduleSnapshot,
} from '../src/client/timelineUndo'

describe('TimelineUndoManager', () => {
  it('supports push, undo, redo, and labels per board', async () => {
    const mgr = new TimelineUndoManager(50)
    let value = 'A'

    mgr.push('board-1', {
      label: 'Edit title',
      undo: async () => { value = 'A' },
      redo: async () => { value = 'B' },
    })
    value = 'B'

    expect(mgr.getSnapshot('board-1')).toMatchObject({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Edit title',
      redoLabel: null,
      undoCount: 1,
      redoCount: 0,
      busy: false,
    })
    expect(mgr.getSnapshot('board-2').canUndo).toBe(false)

    const undone = await mgr.undo('board-1')
    expect(undone?.label).toBe('Edit title')
    expect(value).toBe('A')
    expect(mgr.getSnapshot('board-1')).toMatchObject({
      canUndo: false,
      canRedo: true,
      undoLabel: null,
      redoLabel: 'Edit title',
      undoCount: 0,
      redoCount: 1,
    })

    const redone = await mgr.redo('board-1')
    expect(redone?.label).toBe('Edit title')
    expect(value).toBe('B')
    expect(mgr.getSnapshot('board-1')).toMatchObject({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Edit title',
      redoLabel: null,
    })
  })

  it('clears redoStack whenever a new action is pushed', async () => {
    const mgr = new TimelineUndoManager(50)
    mgr.push('b1', { label: 'Step 1', undo: async () => {}, redo: async () => {} })
    mgr.push('b1', { label: 'Step 2', undo: async () => {}, redo: async () => {} })
    await mgr.undo('b1')
    expect(mgr.getSnapshot('b1').canRedo).toBe(true)

    mgr.push('b1', { label: 'Step 3', undo: async () => {}, redo: async () => {} })
    expect(mgr.getSnapshot('b1')).toMatchObject({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Step 3',
      redoLabel: null,
      undoCount: 2,
      redoCount: 0,
    })
  })

  it('enforces max stack cap by dropping oldest entries', async () => {
    const mgr = new TimelineUndoManager(3)
    for (let i = 1; i <= 5; i++) {
      mgr.push('b1', { label: `Action ${i}`, undo: async () => {}, redo: async () => {} })
    }
    expect(mgr.getSnapshot('b1').undoCount).toBe(3)
    expect(mgr.getSnapshot('b1').undoLabel).toBe('Action 5')

    const labels: string[] = []
    while (mgr.getSnapshot('b1').canUndo) {
      const e = await mgr.undo('b1')
      if (e) labels.push(e.label)
    }
    expect(labels).toEqual(['Action 5', 'Action 4', 'Action 3'])
  })

  it('guards against re-recording while undo or redo replay is executing', async () => {
    const mgr = new TimelineUndoManager(50)
    mgr.push('b1', {
      label: 'Resize task',
      undo: async () => {
        expect(mgr.isReplaying('b1')).toBe(true)
        mgr.push('b1', { label: 'Spurious nested push', undo: async () => {}, redo: async () => {} })
      },
      redo: async () => {
        expect(mgr.isReplaying('b1')).toBe(true)
        mgr.push('b1', { label: 'Spurious redo push', undo: async () => {}, redo: async () => {} })
      },
    })

    await mgr.undo('b1')
    expect(mgr.isReplaying('b1')).toBe(false)
    expect(mgr.getSnapshot('b1').undoCount).toBe(0)
    expect(mgr.getSnapshot('b1').redoCount).toBe(1)

    await mgr.redo('b1')
    expect(mgr.isReplaying('b1')).toBe(false)
    expect(mgr.getSnapshot('b1').undoCount).toBe(1)
    expect(mgr.getSnapshot('b1').redoCount).toBe(0)
  })

  it('restores entry to stack and clears busy flag when replay fails', async () => {
    const mgr = new TimelineUndoManager(50)
    mgr.push('b1', {
      label: 'Flaky edit',
      undo: async () => { throw new Error('network failed') },
      redo: async () => {},
    })

    await expect(mgr.undo('b1')).rejects.toThrow('network failed')
    expect(mgr.getSnapshot('b1')).toMatchObject({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Flaky edit',
      busy: false,
    })
  })

  it('rebinds dependency ID across undo -> redo -> undo for added dependencies', async () => {
    const mgr = new TimelineUndoManager(50)
    let nextId = 2
    const deletedIds: string[] = []
    const createdCalls: Array<{ predecessorCardId: string; successorCardId: string; depType: string; lagDays: number }> = []

    const entry = createAddDependencyUndoEntry({
      initialDepId: 'dep-1',
      predecessorCardId: 'card-a',
      successorCardId: 'card-b',
      depType: 'FS',
      lagDays: 2,
      createDep: async (input) => {
        createdCalls.push(input)
        return { dependency: { id: `dep-${nextId++}` } }
      },
      deleteDep: async (depId) => {
        deletedIds.push(depId)
      },
    })

    mgr.push('b1', entry)
    await mgr.undo('b1')
    expect(deletedIds).toEqual(['dep-1'])

    await mgr.redo('b1')
    expect(createdCalls).toHaveLength(1)
    expect(createdCalls[0]).toEqual({
      predecessorCardId: 'card-a',
      successorCardId: 'card-b',
      depType: 'FS',
      lagDays: 2,
    })

    await mgr.undo('b1')
    expect(deletedIds).toEqual(['dep-1', 'dep-2'])

    await mgr.redo('b1')
    await mgr.undo('b1')
    expect(deletedIds).toEqual(['dep-1', 'dep-2', 'dep-3'])
  })

  it('rebinds dependency ID across undo -> redo -> undo for removed dependencies', async () => {
    const mgr = new TimelineUndoManager(50)
    let nextId = 10
    const deletedIds: string[] = []

    const entry = createRemoveDependencyUndoEntry({
      initialDepId: 'dep-orig',
      predecessorCardId: 'card-a',
      successorCardId: 'card-b',
      depType: 'SS',
      lagDays: 0,
      createDep: async () => ({ dependency: { id: `dep-${nextId++}` } }),
      deleteDep: async (depId) => { deletedIds.push(depId) },
    })

    mgr.push('b1', entry)
    await mgr.undo('b1')
    await mgr.redo('b1')
    expect(deletedIds).toEqual(['dep-10'])

    await mgr.undo('b1')
    await mgr.redo('b1')
    expect(deletedIds).toEqual(['dep-10', 'dep-11'])
  })

  it('captures and restores multi-card schedule snapshots for cascaded auto-schedule moves', async () => {
    const beforeCards = [
      { id: 'c1', startAt: '2026-01-01T09:00:00.000Z', dueAt: '2026-01-03T17:00:00.000Z', isMilestone: false },
      { id: 'c2', startAt: '2026-01-04T09:00:00.000Z', dueAt: '2026-01-06T17:00:00.000Z', isMilestone: false },
      { id: 'c3', startAt: '2026-01-10T09:00:00.000Z', dueAt: '2026-01-12T17:00:00.000Z', isMilestone: false },
    ]
    const beforeMap = captureCardSchedules(beforeCards)

    // c1 moved +2d, auto-schedule cascaded c2 +2d; c3 unchanged
    const afterCards = [
      { id: 'c1', startAt: '2026-01-03T09:00:00.000Z', dueAt: '2026-01-05T17:00:00.000Z', isMilestone: false },
      { id: 'c2', startAt: '2026-01-06T09:00:00.000Z', dueAt: '2026-01-08T17:00:00.000Z', isMilestone: false },
      { id: 'c3', startAt: '2026-01-10T09:00:00.000Z', dueAt: '2026-01-12T17:00:00.000Z', isMilestone: false },
    ]
    const { beforeChanged, afterChanged } = diffCardSchedules(beforeMap, afterCards)
    expect(beforeChanged.map((c) => c.cardId)).toEqual(['c1', 'c2'])
    expect(afterChanged.map((c) => c.cardId)).toEqual(['c1', 'c2'])

    const applied: CardScheduleSnapshot[] = []
    const applySchedule = vi.fn(async (item: CardScheduleSnapshot) => {
      applied.push(item)
    })

    const mgr = new TimelineUndoManager(50)
    mgr.push(
      'b1',
      createMultiCardScheduleUndoEntry({
        label: 'Move task dates',
        beforeChanged,
        afterChanged,
        applySchedule,
      }),
    )

    await mgr.undo('b1')
    expect(applied).toEqual(beforeChanged)

    applied.length = 0
    await mgr.redo('b1')
    expect(applied).toEqual(afterChanged)
  })

  it('detects editable targets so Ctrl+Z is not hijacked in inputs/textareas', () => {
    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget)).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})
