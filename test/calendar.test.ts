import { afterEach, describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { createBoard } from '../src/server/services/boards'
import {
  atLocalHour,
  buildTimelineAxis,
  durationDays,
  layoutWeekSpans,
  localDay,
  monthWeeks,
  moveSchedule,
  moveScheduleByDelta,
  rangeDays,
  resizeSchedule,
  weekGrid,
} from '../src/shared/schedule'
import type { BusEvent } from '../src/server/events'

let t: TestApp | null = null
afterEach(() => {
  t?.cleanup()
  t = null
})

const patch = (body: unknown): RequestInit => ({ ...json(body), method: 'PATCH' })

describe('Shared schedule math (Calendar, Timeline, Gantt)', () => {
  it('computes normalized ranges, inclusive durations, moves, and resizes', () => {
    const startAt = atLocalHour('2026-12-10', 9)
    const dueAt = atLocalHour('2026-12-14', 17)
    expect(rangeDays({ startAt, dueAt })).toEqual({ start: '2026-12-10', end: '2026-12-14' })
    expect(durationDays({ startAt, dueAt })).toBe(5)
    expect(durationDays({ startAt: null, dueAt })).toBe(1)
    expect(durationDays({ startAt: null, dueAt: null })).toBeNull()

    const moved = moveSchedule({ startAt, dueAt }, '2026-12-20')
    expect(localDay(moved.startAt)).toBe('2026-12-16')
    expect(localDay(moved.dueAt)).toBe('2026-12-20')
    expect(durationDays(moved)).toBe(5)

    const shifted = moveScheduleByDelta({ startAt, dueAt }, -2)
    expect(localDay(shifted.startAt)).toBe('2026-12-08')
    expect(localDay(shifted.dueAt)).toBe('2026-12-12')

    const resizedDue = resizeSchedule({ startAt, dueAt }, 'due', '2026-12-18')
    expect(localDay(resizedDue.startAt)).toBe('2026-12-10')
    expect(localDay(resizedDue.dueAt)).toBe('2026-12-18')

    const resizedStart = resizeSchedule({ startAt, dueAt }, 'start', '2026-12-12')
    expect(localDay(resizedStart.startAt)).toBe('2026-12-12')
    expect(localDay(resizedStart.dueAt)).toBe('2026-12-14')
  })

  it('builds month weeks and 7-day week grids', () => {
    const weeks = monthWeeks(2026, 11) // December 2026
    expect(weeks.length).toBe(5)
    expect(weeks[0].length).toBe(7)
    expect(weeks[0][0].day).toBe('2026-11-29')
    expect(weeks[4][6].day).toBe('2027-01-02')

    const wk = weekGrid('2026-12-22')
    expect(wk.length).toBe(7)
    expect(wk[0].day).toBe('2026-12-20')
    expect(wk[6].day).toBe('2026-12-26')
  })

  it('packs multi-day spans into non-overlapping lanes and marks week continuations', () => {
    const items = [
      { id: 'a', range: { startAt: atLocalHour('2026-12-18', 9), dueAt: atLocalHour('2026-12-23', 17) }, item: 'A' },
      { id: 'b', range: { startAt: atLocalHour('2026-12-21', 9), dueAt: atLocalHour('2026-12-28', 17) }, item: 'B' },
      { id: 'c', range: { startAt: atLocalHour('2026-12-24', 9), dueAt: atLocalHour('2026-12-25', 17) }, item: 'C' },
    ]
    const spans = layoutWeekSpans(items, '2026-12-20', '2026-12-26')
    expect(spans.length).toBe(3)

    const a = spans.find((s) => s.id === 'a')!
    const b = spans.find((s) => s.id === 'b')!
    const c = spans.find((s) => s.id === 'c')!

    expect(a.colStart).toBe(0)
    expect(a.colSpan).toBe(4) // Dec 20..23
    expect(a.continuesLeft).toBe(true)
    expect(a.continuesRight).toBe(false)

    expect(b.colStart).toBe(1)
    expect(b.colSpan).toBe(6) // Dec 21..26
    expect(b.continuesLeft).toBe(false)
    expect(b.continuesRight).toBe(true)
    expect(b.lane).not.toBe(a.lane) // overlaps with A

    expect(c.colStart).toBe(4) // Dec 24..25 fits right after A on lane 0
    expect(c.colSpan).toBe(2)
    expect(c.lane).toBe(a.lane)
  })

  it('builds timeline/Gantt axes with month groupings across zoom levels', () => {
    const axis = buildTimelineAxis('2026-12-20', 'week', 20)
    expect(axis.days.length).toBe(20)
    expect(axis.startDay).toBe('2026-12-20')
    expect(axis.endDay).toBe('2027-01-08')
    expect(axis.months.length).toBe(2)
    expect(axis.months[0].span).toBe(12) // Dec 20..31
    expect(axis.months[1].span).toBe(8)  // Jan 1..8
  })
})

describe('Collaborative Calendar, Timeline & Gantt API', () => {
  it('supports scheduled card creation, task start/due dates, multi-user sync, and SSE broadcasts', async () => {
    t = makeApp()
    const events: BusEvent[] = []
    const unsub = t.ctx.bus.subscribe((ev) => events.push(ev))

    const alice = await asUser(t.app, t.password, 'Alice Engineer', 'alice.eng')
    const bob = await asUser(t.app, t.password, 'Bob Designer', 'bob.des')
    const aliceRow = t.ctx.db.get<any>("SELECT * FROM members WHERE username = 'alice.eng'")!
    const board = createBoard(t.ctx, { member: aliceRow, clientId: null }, { title: 'Launch Schedule', visibility: 'workspace' })

    const snap0 = await api(t.app, alice, `/api/boards/${board.id}`)
    const listId = snap0.data.lists[0].id

    // Quick-create a card with start and due dates
    const startIso = '2026-12-22T17:00:00.000Z'
    const dueIso = '2026-12-26T23:00:00.000Z'
    const created = await api(t.app, alice, `/api/lists/${listId}/cards`, json({
      title: 'Rotor blade mock-up',
      startAt: startIso,
      dueAt: dueIso,
    }))
    expect(created.status).toBe(201)
    const cardId = created.data.cards[0].id
    expect(created.data.cards[0].startAt).toBe(startIso)
    expect(created.data.cards[0].dueAt).toBe(dueIso)

    // Add a checklist and task with BOTH startAt and dueAt
    const clRes = await api(t.app, alice, `/api/cards/${cardId}/checklists`, json({ title: 'Build steps' }))
    expect(clRes.status).toBe(201)
    const ciRes = await api(t.app, alice, `/api/checklists/${clRes.data.id}/items`, json({ text: 'CNC hub fixture' }))
    expect(ciRes.status).toBe(201)
    const checkItemId = ciRes.data.id

    const taskStart = '2026-12-23T17:00:00.000Z'
    const taskDue = '2026-12-25T23:00:00.000Z'
    const patchedTask = await api(t.app, alice, `/api/check-items/${checkItemId}`, patch({
      startAt: taskStart,
      dueAt: taskDue,
    }))
    expect(patchedTask.status).toBe(200)
    expect(patchedTask.data.startAt).toBe(taskStart)
    expect(patchedTask.data.dueAt).toBe(taskDue)

    // Bob (another signed-in user) sees the exact same card and dated task on the board calendar/Gantt
    const bobSnap = await api(t.app, bob, `/api/boards/${board.id}`)
    expect(bobSnap.status).toBe(200)
    const bobCard = bobSnap.data.cards.find((c: any) => c.id === cardId)
    expect(bobCard.startAt).toBe(startIso)
    expect(bobCard.dueAt).toBe(dueIso)
    const bobCheck = bobSnap.data.checks.find((ch: any) => ch.id === checkItemId)
    expect(bobCheck).toBeTruthy()
    expect(bobCheck.startAt).toBe(taskStart)
    expect(bobCheck.dueAt).toBe(taskDue)

    // Bob reschedules the card and task -> Alice sees Bob's updates immediately
    const newDue = '2026-12-29T23:00:00.000Z'
    const bobPatchCard = await api(t.app, bob, `/api/cards/${cardId}`, patch({ dueAt: newDue }))
    expect(bobPatchCard.status).toBe(200)

    const aliceSnap = await api(t.app, alice, `/api/boards/${board.id}`)
    expect(aliceSnap.data.cards.find((c: any) => c.id === cardId).dueAt).toBe(newDue)

    // Card detail also reflects task startAt & dueAt
    const detail = await api(t.app, alice, `/api/cards/${cardId}`)
    expect(detail.data.checklists[0].items[0].startAt).toBe(taskStart)
    expect(detail.data.checklists[0].items[0].dueAt).toBe(taskDue)

    // EventBus published board updates for live collaboration
    expect(events.some((e) => e.type === 'board' && e.boardId === board.id && e.cardId === cardId)).toBe(true)
    unsub()
  })

  it('prevents read-only observers from changing card or task dates', async () => {
    t = makeApp()
    const admin = await asUser(t.app, t.password, 'Jordan Lee', 'jordan.lee')
    const observer = await asUser(t.app, t.password, 'Viewer Person', 'viewer.person')
    t.ctx.db.run("UPDATE members SET role = 'observer' WHERE username = 'viewer.person'")

    const jordanRow = t.ctx.db.get<any>("SELECT * FROM members WHERE username = 'jordan.lee'")!
    const board = createBoard(t.ctx, { member: jordanRow, clientId: null }, { title: 'Observer Board', visibility: 'workspace' })
    const snap = await api(t.app, admin, `/api/boards/${board.id}`)
    const listId = snap.data.lists[0].id

    const created = await api(t.app, admin, `/api/lists/${listId}/cards`, json({
      title: 'Protected card',
      startAt: '2026-12-22T17:00:00.000Z',
      dueAt: '2026-12-24T23:00:00.000Z',
    }))
    const cardId = created.data.cards[0].id
    const cl = await api(t.app, admin, `/api/cards/${cardId}/checklists`, json({ title: 'Tasks' }))
    const ci = await api(t.app, admin, `/api/checklists/${cl.data.id}/items`, json({ text: 'Protected task' }))
    const itemId = ci.data.id
    await api(t.app, admin, `/api/check-items/${itemId}`, patch({ dueAt: '2026-12-23T23:00:00.000Z' }))

    // Observer can view the board & calendar items, with canEdit === false
    const obsSnap = await api(t.app, observer, `/api/boards/${board.id}`)
    expect(obsSnap.status).toBe(200)
    expect(obsSnap.data.board.canEdit).toBe(false)
    expect(obsSnap.data.cards.length).toBe(1)
    expect(obsSnap.data.checks.length).toBe(1)

    // Observer cannot edit card dates, create a scheduled card, or edit task dates
    const denyCard = await api(t.app, observer, `/api/cards/${cardId}`, patch({ dueAt: '2026-12-30T23:00:00.000Z' }))
    expect(denyCard.status).toBe(403)

    const denyTask = await api(t.app, observer, `/api/check-items/${itemId}`, patch({ startAt: '2026-12-22T17:00:00.000Z' }))
    expect(denyTask.status).toBe(403)

    const denyCreate = await api(t.app, observer, `/api/lists/${listId}/cards`, json({ title: 'Nope', dueAt: '2026-12-25T17:00:00.000Z' }))
    expect(denyCreate.status).toBe(403)
  })
})
