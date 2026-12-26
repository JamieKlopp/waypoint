import { describe, expect, it } from 'vitest'
import {
  COLLAPSED_COLUMN_WIDTH,
  GANTT_COLUMNS,
  TIMELINE_COLUMNS,
  autoFitWidth,
  clampColumnWidth,
  columnStorageKeys,
  defaultLayout,
  effectiveColumnWidth,
  gridTemplate,
  loadColumnLayout,
  resetColumnLayout,
  sanitizeLayout,
  saveColumnLayout,
  setColumnCollapsed,
  setColumnWidth,
  totalColumnsWidth,
  type StorageLike,
} from '../src/client/columnLayout'

function memStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k)! : null),
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

const name = TIMELINE_COLUMNS.find((c) => c.id === 'name')!
const list = TIMELINE_COLUMNS.find((c) => c.id === 'list')!

describe('column width clamping', () => {
  it('clamps to per-column min and max', () => {
    expect(clampColumnWidth(10, name)).toBe(name.minWidth)
    expect(clampColumnWidth(5000, name)).toBe(560)
    expect(clampColumnWidth(360.4, name)).toBe(360)
    expect(clampColumnWidth(0, list)).toBe(list.minWidth)
    expect(clampColumnWidth(900, list)).toBe(320)
  })

  it('falls back to the default for non-finite widths', () => {
    expect(clampColumnWidth(Number.NaN, name)).toBe(name.defaultWidth)
    expect(clampColumnWidth(Number.POSITIVE_INFINITY, name)).toBe(name.defaultWidth)
  })

  it('setColumnWidth clamps and leaves other columns alone', () => {
    const next = setColumnWidth(defaultLayout(TIMELINE_COLUMNS), name, 360)
    expect(next.widths.name).toBe(360)
    expect(next.widths.list).toBe(list.defaultWidth)
    expect(setColumnWidth(next, name, -50).widths.name).toBe(name.minWidth)
  })

  it('every Timeline and Gantt data column is resizable with sensible bounds', () => {
    for (const c of [...TIMELINE_COLUMNS, ...GANTT_COLUMNS]) {
      expect(c.minWidth).toBeLessThanOrEqual(c.defaultWidth)
      expect(c.defaultWidth).toBeLessThanOrEqual(c.maxWidth)
    }
    expect(TIMELINE_COLUMNS.map((c) => c.id)).toEqual(['num', 'name', 'list', 'who', 'start', 'end', 'dur', 'pct', 'pred'])
    expect(GANTT_COLUMNS.map((c) => c.id)).toEqual(['title', 'owner', 'start', 'due', 'dur'])
  })
})

describe('column layout persistence', () => {
  it('uses per user + board key with per-user fallback', () => {
    expect(columnStorageKeys('timeline', 'm1', 'b1')).toEqual(['rw.timeline.colWidths.m1.b1', 'rw.timeline.colWidths.m1'])
    expect(columnStorageKeys('gantt', null, 'b1')[0]).toBe('rw.gantt.colWidths.anon.b1')
  })

  it('saves and loads widths and collapsed columns', () => {
    const store = memStorage()
    let layout = setColumnWidth(defaultLayout(TIMELINE_COLUMNS), name, 360)
    layout = setColumnCollapsed(layout, list, true)
    saveColumnLayout('timeline', 'm1', 'b1', layout, store)
    const loaded = loadColumnLayout('timeline', 'm1', 'b1', TIMELINE_COLUMNS, store)
    expect(loaded.widths.name).toBe(360)
    expect(loaded.collapsed).toEqual(['list'])
  })

  it('falls back to the per-user layout for another board', () => {
    const store = memStorage()
    store.setItem('rw.gantt.colWidths.m1', JSON.stringify({ widths: { title: 300 }, collapsed: ['dur'] }))
    const loaded = loadColumnLayout('gantt', 'm1', 'other', GANTT_COLUMNS, store)
    expect(loaded.widths.title).toBe(300)
    expect(loaded.collapsed).toEqual(['dur'])
  })

  it('sanitizes corrupt or out-of-range stored data', () => {
    const store = memStorage()
    store.setItem('rw.timeline.colWidths.m1.b1', '{not json')
    expect(loadColumnLayout('timeline', 'm1', 'b1', TIMELINE_COLUMNS, store)).toEqual(defaultLayout(TIMELINE_COLUMNS))
    const sane = sanitizeLayout({ widths: { name: 9999, list: 'wide' }, collapsed: ['name', 'list', 'bogus', 'list'] }, TIMELINE_COLUMNS)
    expect(sane.widths.name).toBe(560)
    expect(sane.widths.list).toBe(list.defaultWidth)
    // Task Name can never be collapsed
    expect(sane.collapsed).toEqual(['list'])
  })

  it('reset removes stored layouts so defaults return', () => {
    const store = memStorage()
    saveColumnLayout('timeline', 'm1', 'b1', setColumnWidth(defaultLayout(TIMELINE_COLUMNS), name, 400), store)
    store.setItem('rw.timeline.colWidths.m1', JSON.stringify({ widths: { name: 300 } }))
    resetColumnLayout('timeline', 'm1', 'b1', store)
    expect(store.data.size).toBe(0)
    expect(loadColumnLayout('timeline', 'm1', 'b1', TIMELINE_COLUMNS, store).widths.name).toBe(name.defaultWidth)
  })
})

describe('collapsed columns and templates', () => {
  it('collapsed columns render as a slim strip and cannot collapse primary columns', () => {
    let layout = setColumnCollapsed(defaultLayout(TIMELINE_COLUMNS), list, true)
    expect(effectiveColumnWidth(layout, list)).toBe(COLLAPSED_COLUMN_WIDTH)
    layout = setColumnCollapsed(layout, name, true)
    expect(layout.collapsed).toEqual(['list'])
    layout = setColumnCollapsed(layout, list, false)
    expect(effectiveColumnWidth(layout, list)).toBe(list.defaultWidth)
  })

  it('builds a pixel grid template and total width', () => {
    const layout = setColumnCollapsed(defaultLayout(GANTT_COLUMNS), GANTT_COLUMNS[4], true)
    expect(gridTemplate(layout, GANTT_COLUMNS)).toBe('200px 96px 108px 108px 22px')
    expect(totalColumnsWidth(layout, GANTT_COLUMNS)).toBe(200 + 96 + 108 + 108 + 22)
  })
})

describe('auto-fit width', () => {
  it('fits the widest measured content plus padding', () => {
    expect(autoFitWidth([80, 210, 150], name)).toBe(224)
  })

  it('clamps to min and max', () => {
    expect(autoFitWidth([5], list)).toBe(list.minWidth)
    expect(autoFitWidth([2000], name)).toBe(560)
  })

  it('returns the default when nothing was measured', () => {
    expect(autoFitWidth([], name)).toBe(name.defaultWidth)
  })
})
