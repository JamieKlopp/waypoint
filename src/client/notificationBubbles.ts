import type { Notification } from '../shared/types'

/** How long a popup bubble stays, counted only while the tab is foregrounded. */
export const BUBBLE_DURATION_MS = 7000
/** Most bubbles shown at once; older ones drop off the stack (they stay in the drawer). */
export const MAX_VISIBLE_BUBBLES = 5
export const NOTIFICATION_EVENT = 'waypoint-notification'
export const NOTIFICATIONS_OPEN_EVENT = 'waypoint-notifications-open'

export interface LiveNotificationEvent {
  type?: string
  notificationId?: string | null
  reason?: 'created' | 'read' | null
}

/**
 * Decides whether a live server event should pop a bubble. Only freshly created
 * notifications qualify, and each notification id pops at most once, so a
 * reconnect, a read-state change, or a duplicate delivery never replays a bubble.
 * Marks the id as seen when it returns true.
 */
export function claimBubble(event: LiveNotificationEvent, seen: Set<string>): string | null {
  if (!event || event.type !== 'notification') return null
  if (event.reason !== 'created') return null
  const id = event.notificationId
  if (!id || typeof id !== 'string') return null
  if (seen.has(id)) return null
  seen.add(id)
  return id
}

export interface ForegroundState {
  visible: boolean
  focused: boolean
}

/** The countdown only runs while the tab is visible and the window has focus. */
export function isForeground(state: ForegroundState): boolean {
  return state.visible && state.focused
}

export interface BubbleTimer {
  remaining: number
  /** Timestamp when the running stretch began, or null while paused. */
  since: number | null
}

export function createBubbleTimer(duration = BUBBLE_DURATION_MS, now = 0, running = false): BubbleTimer {
  return { remaining: duration, since: running ? now : null }
}

/** Brings the timer up to now, then starts or pauses it according to running. */
export function updateBubbleTimer(timer: BubbleTimer, now: number, running: boolean): BubbleTimer {
  let remaining = timer.remaining
  if (timer.since !== null) remaining = Math.max(0, remaining - Math.max(0, now - timer.since))
  return { remaining, since: running && remaining > 0 ? now : null }
}

export function bubbleExpired(timer: BubbleTimer, now: number): boolean {
  const remaining = timer.since !== null ? timer.remaining - Math.max(0, now - timer.since) : timer.remaining
  return remaining <= 0
}

export function bubbleRemaining(timer: BubbleTimer, now: number): number {
  return timer.since !== null ? Math.max(0, timer.remaining - Math.max(0, now - timer.since)) : timer.remaining
}

/** Adds a bubble to the stack (newest first) and caps the visible count. */
export function pushBubble<T extends { id: string }>(stack: T[], bubble: T, max = MAX_VISIBLE_BUBBLES): T[] {
  if (stack.some((b) => b.id === bubble.id)) return stack
  return [bubble, ...stack].slice(0, max)
}

/** Badge text: nothing at 0, the count up to 99, then "99+". */
export function badgeText(unread: number): string | null {
  if (!Number.isFinite(unread) || unread <= 0) return null
  return unread > 99 ? '99+' : String(Math.floor(unread))
}

/** Short sentence for a bubble, naming who did it. */
export function bubbleText(note: Notification, actorName: string | null): string {
  const title = note.data.cardTitle || 'a card'
  const who = actorName || 'Someone'
  const item = note.data.item
  if (note.type === 'mention') return who + ' mentioned you on “' + title + '”'
  if (note.type === 'assigned') return item ? who + ' assigned you “' + item + '” on “' + title + '”' : who + ' assigned you to “' + title + '”'
  if (note.type === 'comment') return who + ' commented on “' + title + '”'
  if (note.type === 'due_soon') return item ? '“' + item + '” on “' + title + '” is due soon' : '“' + title + '” is due soon'
  if (note.type === 'overdue') return item ? '“' + item + '” on “' + title + '” is overdue' : '“' + title + '” is overdue'
  return 'New notification on “' + title + '”'
}
