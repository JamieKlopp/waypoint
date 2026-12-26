import { afterEach, describe, expect, it } from 'vitest'
import type { BusEvent } from '../src/server/events'
import { api, asUser, json, login, makeApp, type TestApp } from './helpers'
import {
  BUBBLE_DURATION_MS,
  MAX_VISIBLE_BUBBLES,
  badgeText,
  bubbleExpired,
  bubbleRemaining,
  bubbleText,
  claimBubble,
  createBubbleTimer,
  isForeground,
  pushBubble,
  updateBubbleTimer,
} from '../src/client/notificationBubbles'
import type { Notification } from '../src/shared/types'

let current: TestApp | null = null
afterEach(() => {
  current?.cleanup()
  current = null
})

describe('live notification events', () => {
  it('publishes a created event with the notification id, and a read event when marked read', async () => {
    const t = makeApp()
    current = t
    const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
    const rileyCookie = await login(t.app, t.password)
    const rileyRes = await api(t.app, rileyCookie, '/api/session/identity', json({ displayName: 'Riley Okonkwo', username: 'riley' }))
    const rileyId = rileyRes.data.me.id as string
    const board = await api(t.app, avery, '/api/boards', json({ title: 'Northwind', template: 'standard' }))
    const snap = await api(t.app, avery, '/api/boards/' + board.data.id)
    const list = snap.data.lists[0]
    const made = await api(t.app, avery, '/api/lists/' + list.id + '/cards', json({ title: 'Sketch the latch' }))
    const cardId = made.data.cards[0].id as string

    const events: BusEvent[] = []
    const unsub = t.ctx.bus.subscribe((e) => events.push(e))
    const comment = await api(t.app, avery, '/api/cards/' + cardId + '/comments', json({ body: 'Hello @riley please look' }))
    expect(comment.status).toBe(201)
    const created = events.filter((e) => e.type === 'notification' && e.notificationReason === 'created')
    expect(created).toHaveLength(1)
    expect(created[0].memberId).toBe(rileyId)
    const notes = await api(t.app, rileyCookie, '/api/notifications')
    expect(created[0].notificationId).toBe(notes.data.notifications[0].id)
    expect(notes.data.unread).toBe(1)

    events.length = 0
    const read = await api(t.app, rileyCookie, '/api/notifications/read', json({ ids: [created[0].notificationId] }))
    expect(read.data.unread).toBe(0)
    const readEvents = events.filter((e) => e.type === 'notification')
    expect(readEvents.length).toBeGreaterThan(0)
    expect(readEvents.every((e) => e.notificationReason === 'read' && !e.notificationId)).toBe(true)
    unsub()
  })

  it('does not publish a created event when a duplicate is ignored', async () => {
    const t = makeApp()
    current = t
    const { notify } = await import('../src/server/services/notifications')
    const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
    const rileyCookie = await login(t.app, t.password)
    const rileyRes = await api(t.app, rileyCookie, '/api/session/identity', json({ displayName: 'Riley Okonkwo', username: 'riley' }))
    void avery
    const events: BusEvent[] = []
    t.ctx.bus.subscribe((e) => events.push(e))
    const input = { memberId: rileyRes.data.me.id as string, type: 'due_soon' as const, dedupeKey: 'same-key' }
    expect(notify(t.ctx, input)).toBe(true)
    expect(notify(t.ctx, input)).toBe(false)
    expect(events.filter((e) => e.notificationReason === 'created')).toHaveLength(1)
  })
})

describe('bubble event dedupe', () => {
  it('only pops for new created notifications, once per id', () => {
    const seen = new Set<string>()
    expect(claimBubble({ type: 'notification', reason: 'created', notificationId: 'nt_1' }, seen)).toBe('nt_1')
    // Duplicate delivery or reconnect replay of the same id.
    expect(claimBubble({ type: 'notification', reason: 'created', notificationId: 'nt_1' }, seen)).toBeNull()
    // Read-state changes never pop.
    expect(claimBubble({ type: 'notification', reason: 'read', notificationId: null }, seen)).toBeNull()
    // Old-style events without an id or reason never pop.
    expect(claimBubble({ type: 'notification' }, seen)).toBeNull()
    expect(claimBubble({ type: 'board', reason: 'created', notificationId: 'nt_2' }, seen)).toBeNull()
    expect(claimBubble({ type: 'notification', reason: 'created', notificationId: 'nt_3' }, seen)).toBe('nt_3')
  })

  it('stacks newest first and caps the visible stack', () => {
    let stack: Array<{ id: string }> = []
    for (let i = 1; i <= MAX_VISIBLE_BUBBLES + 2; i++) stack = pushBubble(stack, { id: 'n' + i })
    expect(stack).toHaveLength(MAX_VISIBLE_BUBBLES)
    expect(stack[0].id).toBe('n' + (MAX_VISIBLE_BUBBLES + 2))
    expect(pushBubble(stack, { id: stack[0].id })).toBe(stack)
  })
})

describe('foreground-only bubble timer', () => {
  it('runs only while visible and focused', () => {
    expect(isForeground({ visible: true, focused: true })).toBe(true)
    expect(isForeground({ visible: false, focused: true })).toBe(false)
    expect(isForeground({ visible: true, focused: false })).toBe(false)
  })

  it('counts down only during foreground time', () => {
    let t = createBubbleTimer(BUBBLE_DURATION_MS, 0, true)
    t = updateBubbleTimer(t, 2000, true)
    expect(bubbleRemaining(t, 2000)).toBe(5000)
    // Tab hidden: pause.
    t = updateBubbleTimer(t, 3000, false)
    expect(bubbleRemaining(t, 3000)).toBe(4000)
    // Long time in the background does not count.
    expect(bubbleRemaining(t, 60000)).toBe(4000)
    expect(bubbleExpired(t, 60000)).toBe(false)
    // Back in the foreground: resumes with the remaining time.
    t = updateBubbleTimer(t, 60000, true)
    t = updateBubbleTimer(t, 63000, true)
    expect(bubbleRemaining(t, 63000)).toBe(1000)
    expect(bubbleExpired(t, 63999)).toBe(false)
    expect(bubbleExpired(t, 64000)).toBe(true)
  })

  it('starts paused when the notification arrives while backgrounded', () => {
    let t = createBubbleTimer(BUBBLE_DURATION_MS, 0, false)
    expect(bubbleRemaining(t, 30000)).toBe(BUBBLE_DURATION_MS)
    t = updateBubbleTimer(t, 30000, true)
    expect(bubbleExpired(t, 30000 + BUBBLE_DURATION_MS - 1)).toBe(false)
    expect(bubbleExpired(t, 30000 + BUBBLE_DURATION_MS)).toBe(true)
  })

  it('pauses while hovered', () => {
    let t = createBubbleTimer(BUBBLE_DURATION_MS, 0, true)
    t = updateBubbleTimer(t, 1000, false) // hover starts
    t = updateBubbleTimer(t, 9000, true) // hover ends
    expect(bubbleRemaining(t, 9000)).toBe(6000)
  })
})

describe('badge and bubble text', () => {
  it('formats the unread badge', () => {
    expect(badgeText(0)).toBeNull()
    expect(badgeText(1)).toBe('1')
    expect(badgeText(42)).toBe('42')
    expect(badgeText(100)).toBe('99+')
  })

  it('names the actor and card', () => {
    const base: Notification = { id: 'nt_1', type: 'mention', boardId: 'b', cardId: 'c', actorId: 'a', data: { cardTitle: 'Latch' }, createdAt: '', readAt: null }
    expect(bubbleText(base, 'Avery Chen')).toBe('Avery Chen mentioned you on “Latch”')
    expect(bubbleText({ ...base, type: 'assigned' }, 'Avery Chen')).toBe('Avery Chen assigned you to “Latch”')
    expect(bubbleText({ ...base, type: 'comment' }, null)).toBe('Someone commented on “Latch”')
    expect(bubbleText({ ...base, type: 'overdue' }, null)).toBe('“Latch” is overdue')
  })
})
