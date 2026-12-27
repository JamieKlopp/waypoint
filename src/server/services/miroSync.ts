import { envGet } from '../config'
// On-demand "Sync Miro" for boards that are kept in step with a Miro board
// (listed in WAYPOINT_SYNC_BOARD_IDS). A click asks the on-demand sync routine
// to run the two-way sync; the sync script then reports back on the localhost-only
// completion endpoint, and every open tab on the board is told over SSE.
// The webhook is signed exactly like the feedback webhook: Authorization: Bearer <secret>.
// The secret is only ever read from the environment and is never logged.

import type { Ctx } from '../context'

/** Boards with on-demand Miro sync, from WAYPOINT_SYNC_BOARD_IDS (comma-separated board ids). Empty by default. */
export function miroSyncBoardIds(env: NodeJS.ProcessEnv = process.env): string[] {
  return (envGet(env, 'SYNC_BOARD_IDS') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
}
export const MIRO_SYNC_WEBHOOK_TIMEOUT_MS = 5000
export const MIRO_SYNC_COOLDOWN_MS = 15_000
/** A sync that never reports back is treated as failed after this long. */
export const MIRO_SYNC_ACTIVITY_THROTTLE_MS = 60_000
export const MIRO_SYNC_STALE_MS = 10 * 60_000

export type MiroSyncState = 'idle' | 'syncing' | 'error'

export interface MiroSyncStatus {
  boardId: string
  enabled: boolean
  state: MiroSyncState
  lastTriggeredAt: string | null
  lastSyncedAt: string | null
  lastSummary: string | null
  lastError: string | null
  triggeredBy: string | null
  cooldownUntil: string | null
}

interface Entry {
  state: MiroSyncState
  lastTriggeredAt: number | null
  lastSyncedAt: string | null
  lastSummary: string | null
  lastError: string | null
  triggeredBy: string | null
  /** Last time board activity (open/edit) started a sync; separate from the manual cooldown. */
  lastActivityTriggeredAt: number | null
  lastManualTriggeredAt: number | null
  /** Last time a sync reported completion. */
  lastCompletedAt: number | null
}

const entries = new Map<string, Entry>()

export function isMiroSyncBoard(boardId: string): boolean {
  return miroSyncBoardIds().includes(boardId)
}

function entryFor(boardId: string): Entry {
  let e = entries.get(boardId)
  if (!e) {
    e = { state: 'idle', lastTriggeredAt: null, lastSyncedAt: null, lastSummary: null, lastError: null, triggeredBy: null, lastActivityTriggeredAt: null, lastManualTriggeredAt: null, lastCompletedAt: null }
    entries.set(boardId, e)
  }
  return e
}

/** Test helper: forget all in-memory sync status. */
export function resetMiroSyncState(): void {
  entries.clear()
}

function settleStale(e: Entry, now: number): void {
  if (e.state === 'syncing' && e.lastTriggeredAt !== null && now - e.lastTriggeredAt > MIRO_SYNC_STALE_MS) {
    e.state = 'error'
    e.lastError = 'The Miro sync did not report back'
  }
}

export function getMiroSyncStatus(boardId: string, now = Date.now()): MiroSyncStatus {
  const enabled = isMiroSyncBoard(boardId)
  if (!enabled) {
    return {
      boardId,
      enabled: false,
      state: 'idle',
      lastTriggeredAt: null,
      lastSyncedAt: null,
      lastSummary: null,
      lastError: null,
      triggeredBy: null,
      cooldownUntil: null,
    }
  }
  const e = entryFor(boardId)
  settleStale(e, now)
  const cooldownUntil =
    e.lastManualTriggeredAt !== null && now - e.lastManualTriggeredAt < MIRO_SYNC_COOLDOWN_MS
      ? new Date(e.lastManualTriggeredAt + MIRO_SYNC_COOLDOWN_MS).toISOString()
      : null
  return {
    boardId,
    enabled: true,
    state: e.state,
    lastTriggeredAt: e.lastTriggeredAt !== null ? new Date(e.lastTriggeredAt).toISOString() : null,
    lastSyncedAt: e.lastSyncedAt,
    lastSummary: e.lastSummary,
    lastError: e.lastError,
    triggeredBy: e.triggeredBy,
    cooldownUntil,
  }
}

function webhookSecret(env: NodeJS.ProcessEnv): string | null {
  const secret = envGet(env, 'SYNC_WEBHOOK_SECRET')
  return secret && secret.trim() ? secret : null
}

/**
 * Returns the webhook URL to call, or null when the push is disabled:
 * WAYPOINT_SYNC_WEBHOOK_DISABLED=1, no URL configured, or no secret configured.
 * There is no default URL: the push is off unless WAYPOINT_SYNC_WEBHOOK_URL is set.
 */
export function resolveMiroSyncWebhookUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (envGet(env, 'SYNC_WEBHOOK_DISABLED') === '1') return null
  if (!webhookSecret(env)) return null
  const configured = envGet(env, 'SYNC_WEBHOOK_URL')
  if (configured !== undefined) {
    const trimmed = configured.trim()
    return trimmed ? trimmed : null
  }
  return null
}

export interface MiroSyncRequestPayload {
  event: 'miro_sync_requested'
  boardId: string
  triggeredBy: string
  requestedAt: string
}

/** Sends the webhook POST. Never throws; returns true when the routine accepted it. */
export async function sendMiroSyncWebhook(
  payload: MiroSyncRequestPayload,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  try {
    const url = resolveMiroSyncWebhookUrl(env)
    const secret = webhookSecret(env)
    if (!url || !secret) {
      if (env.NODE_ENV !== 'test') console.error('[miro-sync] webhook not configured; request for ' + payload.boardId + ' not sent')
      return false
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), MIRO_SYNC_WEBHOOK_TIMEOUT_MS)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + secret,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      try {
        await res.arrayBuffer()
      } catch {
        /* ignore */
      }
      if (!res.ok) {
        console.error('[miro-sync] delivery failed for ' + payload.boardId + ': HTTP ' + res.status)
        return false
      }
      return true
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } } | undefined
    const reason =
      e?.name === 'AbortError'
        ? 'timed out after ' + MIRO_SYNC_WEBHOOK_TIMEOUT_MS + ' ms'
        : e?.cause?.code || e?.cause?.message || e?.message || 'network error'
    console.error('[miro-sync] delivery failed for ' + payload.boardId + ': ' + reason)
    return false
  }
}

function broadcast(ctx: Ctx, boardId: string, reloadBoard: boolean): void {
  const status = getMiroSyncStatus(boardId)
  ctx.bus.publish({ type: 'miro-sync', boardId, miroSync: status })
  if (reloadBoard) ctx.bus.publish({ type: 'board', boardId, clientId: null })
}

export interface TriggerResult {
  status: MiroSyncStatus
  triggered: boolean
  cooldown: boolean
}

/**
 * Asks the on-demand sync routine to sync this board. Within the cooldown window a
 * repeat request is ignored (no second webhook) and the current status is returned.
 */
export async function triggerMiroSync(
  ctx: Ctx,
  boardId: string,
  triggeredBy: string,
  opts: { now?: number; env?: NodeJS.ProcessEnv; deliver?: (p: MiroSyncRequestPayload) => Promise<boolean> } = {},
): Promise<TriggerResult> {
  const now = opts.now ?? Date.now()
  const e = entryFor(boardId)
  settleStale(e, now)
  if (e.lastManualTriggeredAt !== null && now - e.lastManualTriggeredAt < MIRO_SYNC_COOLDOWN_MS) {
    return { status: getMiroSyncStatus(boardId, now), triggered: false, cooldown: true }
  }
  e.lastManualTriggeredAt = now
  e.lastTriggeredAt = now
  e.triggeredBy = triggeredBy
  e.state = 'syncing'
  e.lastError = null
  broadcast(ctx, boardId, false)
  const payload: MiroSyncRequestPayload = {
    event: 'miro_sync_requested',
    boardId,
    triggeredBy,
    requestedAt: new Date(now).toISOString(),
  }
  const deliver = opts.deliver ?? ((p: MiroSyncRequestPayload) => sendMiroSyncWebhook(p, opts.env ?? process.env))
  const ok = await deliver(payload)
  if (!ok && e.state === 'syncing' && e.lastTriggeredAt === now) {
    e.state = 'error'
    e.lastError = 'The Miro sync request could not be delivered'
    broadcast(ctx, boardId, false)
  }
  return { status: getMiroSyncStatus(boardId, Date.now()), triggered: true, cooldown: false }
}

export interface MiroSyncCompletePayload {
  boardId?: unknown
  status?: unknown
  summary?: unknown
  changed?: unknown
  error?: unknown
  syncedAt?: unknown
}

function shortText(value: unknown, max = 500): string | null {
  if (value === null || value === undefined) return null
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  const t = s.replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, max) : null
}

/**
 * Records that a sync finished (called by the sync script on localhost) and tells
 * every open tab on the board to refresh its data and the Sync Miro status.
 */
export function recordMiroSyncComplete(ctx: Ctx, boardId: string, payload: MiroSyncCompletePayload, now = Date.now()): MiroSyncStatus {
  const e = entryFor(boardId)
  e.lastCompletedAt = now
  const raw = typeof payload.status === 'string' ? payload.status.toLowerCase() : 'ok'
  const failed = raw === 'error' || raw === 'failed' || raw === 'fail'
  const syncedAt =
    typeof payload.syncedAt === 'string' && !isNaN(Date.parse(payload.syncedAt)) ? new Date(payload.syncedAt).toISOString() : new Date(now).toISOString()
  let summary = shortText(payload.summary)
  if (!summary && typeof payload.changed === 'boolean') summary = payload.changed ? 'Changes synced' : 'No changes'
  else if (!summary && typeof payload.changed === 'number') summary = payload.changed ? payload.changed + ' change(s) synced' : 'No changes'
  if (failed) {
    e.state = 'error'
    e.lastError = shortText(payload.error) ?? summary ?? 'The Miro sync failed'
    if (summary) e.lastSummary = summary
  } else {
    e.state = 'idle'
    e.lastError = null
    e.lastSyncedAt = syncedAt
    e.lastSummary = summary
  }
  broadcast(ctx, boardId, !failed)
  return getMiroSyncStatus(boardId, now)
}

export interface ActivityTriggerResult {
  triggered: boolean
  reason: 'triggered' | 'not-synced-board' | 'syncing' | 'throttled' | 'recently-completed'
}

/**
 * Starts a Miro sync because someone is using the board (opened it, or created,
 * edited, moved or archived a card). Fires at most once every 60 seconds, never
 * while a sync is already running, and never within 60 seconds after a sync
 * finished (so the board reloads that follow completion cannot start another sync
 * and loop). Its throttle is independent of the manual button's 15 second cooldown.
 * Never throws.
 */
export async function triggerMiroSyncFromActivity(
  ctx: Ctx,
  boardId: string,
  reason: string,
  opts: { now?: number; env?: NodeJS.ProcessEnv; deliver?: (p: MiroSyncRequestPayload) => Promise<boolean> } = {},
): Promise<ActivityTriggerResult> {
  try {
    if (!isMiroSyncBoard(boardId)) return { triggered: false, reason: 'not-synced-board' }
    const now = opts.now ?? Date.now()
    const e = entryFor(boardId)
    settleStale(e, now)
    if (e.state === 'syncing') return { triggered: false, reason: 'syncing' }
    if (e.lastCompletedAt !== null && now - e.lastCompletedAt < MIRO_SYNC_ACTIVITY_THROTTLE_MS) {
      return { triggered: false, reason: 'recently-completed' }
    }
    if (e.lastActivityTriggeredAt !== null && now - e.lastActivityTriggeredAt < MIRO_SYNC_ACTIVITY_THROTTLE_MS) {
      return { triggered: false, reason: 'throttled' }
    }
    e.lastActivityTriggeredAt = now
    e.lastTriggeredAt = now
    e.triggeredBy = 'activity: ' + reason
    e.state = 'syncing'
    e.lastError = null
    broadcast(ctx, boardId, false)
    const payload: MiroSyncRequestPayload = {
      event: 'miro_sync_requested',
      boardId,
      triggeredBy: 'activity: ' + reason,
      requestedAt: new Date(now).toISOString(),
    }
    const deliver = opts.deliver ?? ((p: MiroSyncRequestPayload) => sendMiroSyncWebhook(p, opts.env ?? process.env))
    const ok = await deliver(payload)
    if (!ok && e.state === 'syncing' && e.lastTriggeredAt === now) {
      e.state = 'error'
      e.lastError = 'The Miro sync request could not be delivered'
      broadcast(ctx, boardId, false)
    }
    return { triggered: true, reason: 'triggered' }
  } catch (err) {
    console.error('[miro-sync] activity trigger failed: ' + (err instanceof Error ? err.message : String(err)))
    return { triggered: false, reason: 'not-synced-board' }
  }
}

/** Fire-and-forget wrapper for HTTP handlers: never delays or fails the response. */
export function scheduleMiroSyncFromActivity(ctx: Ctx, boardId: string | null | undefined, reason: string): void {
  if (!boardId || !isMiroSyncBoard(boardId)) return
  setImmediate(() => {
    void triggerMiroSyncFromActivity(ctx, boardId, reason)
  })
}

/** Board id for a card, or null. */
export function boardIdForCard(ctx: Ctx, cardId: string): string | null {
  try {
    return ctx.db.get<{ board_id: string }>('SELECT board_id FROM cards WHERE id = ?', [cardId])?.board_id ?? null
  } catch {
    return null
  }
}

/** Board id for a list, or null. */
export function boardIdForList(ctx: Ctx, listId: string): string | null {
  try {
    return ctx.db.get<{ board_id: string }>('SELECT board_id FROM lists WHERE id = ?', [listId])?.board_id ?? null
  } catch {
    return null
  }
}
