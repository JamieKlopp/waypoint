import { envGet } from '../config'
import { createHmac } from 'node:crypto'
import type { Ctx } from '../context'
import type { AiPmJob, AiPmJobStatus, CardDependency, DependencyType } from '../../shared/types'
import { dayKeyToIso } from '../../shared/cpm'
import { localDay } from '../../shared/schedule'
import { HttpError, badRequest, notFound } from '../util/errors'
import { randomId } from '../util/ids'
import { requireBoardAccess } from './permissions'
import { moveCard, updateCard } from './cards'
import { createDependency, createTimelineTask, deleteDependency, dependencyDto } from './timeline'
import type { Actor, BoardRow, CardDependencyRow, CardRow, ListRow, MemberRow } from './rows'
import { isDirectProvider, providerMeta, resolveAiProvider } from './aiProviders'
import { runDirectAiPlan } from './aiPlan'

function scrubSecret(message: string, secret: string | null): string {
  return secret && secret.length >= 4 ? message.split(secret).join('[redacted]') : message
}

export const AI_PM_COOLDOWN_MS = 5_000
export const AI_PM_MAX_JOBS_PER_BOARD = 25
export const AI_PM_PROMPT_MAX = 4000
export const AI_PM_WEBHOOK_TIMEOUT_MS = 15_000

const VALID_JOB_STATUSES = new Set<AiPmJobStatus>(['queued', 'running', 'done', 'error'])

const jobsById = new Map<string, AiPmJob>()
const boardJobIds = new Map<string, string[]>()
const lastSubmitAtByBoard = new Map<string, number>()

export interface AiPmCreateTaskAction {
  type: 'create_task'
  key?: string
  title: string
  listId?: string
  listTitle?: string
  parentKey?: string
  parentCardId?: string
  startDate?: string
  dueDate?: string
  durationDays?: number
  percentComplete?: number
  isMilestone?: boolean
  description?: string
}

export interface AiPmUpdateTaskAction {
  type: 'update_task'
  cardId: string
  title?: string
  listId?: string
  listTitle?: string
  parentCardId?: string | null
  startDate?: string | null
  dueDate?: string | null
  percentComplete?: number
  isMilestone?: boolean
}

export interface AiPmAddDependencyAction {
  type: 'add_dependency'
  predecessorKey?: string
  predecessorCardId?: string
  successorKey?: string
  successorCardId?: string
  depType?: DependencyType
  lagDays?: number
  autoSchedule?: boolean
}

export interface AiPmRemoveDependencyAction {
  type: 'remove_dependency'
  dependencyId: string
}

export type AiPmAction =
  | AiPmCreateTaskAction
  | AiPmUpdateTaskAction
  | AiPmAddDependencyAction
  | AiPmRemoveDependencyAction

/** Test helper: clear all in-memory AI PM jobs and cooldown state. */
export function resetAiPmState(): void {
  jobsById.clear()
  boardJobIds.clear()
  lastSubmitAtByBoard.clear()
}

/**
 * Stripe-style webhook signature:
 * X-Waypoint-Signature: t=<unix_seconds>,v1=<hex_hmac_sha256>
 * where the HMAC-SHA256 is computed over `${t}.${rawJsonBody}` with the trimmed secret.
 */
export function signAiPmWebhookPayload(
  rawJsonBody: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000),
): { header: string; timestamp: number; signature: string } {
  const trimmed = secret.trim()
  const sig = createHmac('sha256', trimmed).update(`${timestampSec}.${rawJsonBody}`).digest('hex')
  return {
    timestamp: timestampSec,
    signature: sig,
    header: `t=${timestampSec},v1=${sig}`,
  }
}

export const DEFAULT_AI_WEBHOOK_SIGNATURE_HEADER = 'X-Waypoint-Signature'

/**
 * Name of the signature header sent with AI Project Builder webhook calls.
 * WAYPOINT_AI_WEBHOOK_SIGNATURE_HEADER overrides the default "X-Waypoint-Signature" so an install
 * whose receiver expects a different header name can keep it. Invalid names fall back to the default.
 */
export function aiPmSignatureHeaderName(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (envGet(env, 'AI_WEBHOOK_SIGNATURE_HEADER') ?? '').trim()
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(raw) ? raw : DEFAULT_AI_WEBHOOK_SIGNATURE_HEADER
}

export function resolveAiPmWebhookConfig(env: NodeJS.ProcessEnv = process.env): { url: string; secret: string } | null {
  if (envGet(env, 'AI_WEBHOOK_DISABLED') === '1') return null
  const secret = (envGet(env, 'AI_WEBHOOK_SECRET') ?? '').trim()
  if (!secret) return null
  const explicitUrl = envGet(env, 'AI_WEBHOOK_URL')?.trim()
  if (explicitUrl === '') return null
  if (!explicitUrl) return null
  return { url: explicitUrl, secret }
}

function storeJob(job: AiPmJob): void {
  jobsById.set(job.id, job)
  const list = boardJobIds.get(job.boardId) ?? []
  list.unshift(job.id)
  while (list.length > AI_PM_MAX_JOBS_PER_BOARD) {
    const evicted = list.pop()
    if (evicted) jobsById.delete(evicted)
  }
  boardJobIds.set(job.boardId, list)
}

export function listAiPmJobs(boardId: string): AiPmJob[] {
  const ids = boardJobIds.get(boardId) ?? []
  const out: AiPmJob[] = []
  for (const id of ids) {
    const job = jobsById.get(id)
    if (job) out.push({ ...job })
  }
  return out
}

export function getAiPmJob(requestId: string): AiPmJob | null {
  const job = jobsById.get(requestId)
  return job ? { ...job } : null
}

function emitJobUpdate(ctx: Ctx, job: AiPmJob): void {
  ctx.bus.publish({
    type: 'ai_pm_update',
    boardId: job.boardId,
    aiPmJob: { ...job },
  })
}

export interface SubmitAiPmOptions {
  now?: number
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
}

export function submitAiPmPrompt(
  ctx: Ctx,
  actor: Actor,
  boardId: string,
  rawPrompt: string,
  opts: SubmitAiPmOptions = {},
): { job: AiPmJob; dispatch: Promise<void> } {
  const access = requireBoardAccess(ctx, actor.member, boardId, 'edit')
  const prompt = String(rawPrompt ?? '').trim()
  if (!prompt) throw badRequest('Please enter a prompt describing what to build')
  if (prompt.length > AI_PM_PROMPT_MAX) {
    throw badRequest(`Prompt is too long (max ${AI_PM_PROMPT_MAX} characters)`)
  }

  const nowMs = opts.now ?? ctx.now().getTime()
  const lastAt = lastSubmitAtByBoard.get(boardId)
  if (lastAt !== undefined && nowMs - lastAt < AI_PM_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((AI_PM_COOLDOWN_MS - (nowMs - lastAt)) / 1000))
    throw new HttpError(429, 'rate_limited', `Please wait ${waitSec}s before sending another AI prompt on this board`)
  }
  lastSubmitAtByBoard.set(boardId, nowMs)

  const isoNow = new Date(nowMs).toISOString()
  const memberName = actor.member.display_name || actor.member.username || actor.member.id
  const job: AiPmJob = {
    id: `aipm_${randomId(12)}`,
    boardId,
    memberId: actor.member.id,
    memberName,
    prompt,
    status: 'queued',
    message: 'Queued for AI project builder…',
    summary: null,
    createdCount: 0,
    updatedCount: 0,
    dependencyCount: 0,
    createdAt: isoNow,
    updatedAt: isoNow,
  }
  storeJob(job)
  emitJobUpdate(ctx, job)

  const env = opts.env ?? process.env
  const active = resolveAiProvider(ctx, env)
  const direct = isDirectProvider(active.provider) && active.enabled
  const cfg = active.provider === 'webhook' && active.enabled ? resolveAiPmWebhookConfig(env) : null
  const payload = {
    requestId: job.id,
    boardId,
    boardName: access.board.title,
    prompt,
    memberId: actor.member.id,
    memberName,
  }

  const dispatch = (async () => {
    if (direct) {
      job.status = 'running'
      job.message = `Asking ${providerMeta(active.provider).label} to draft the plan…`
      job.updatedAt = ctx.now().toISOString()
      emitJobUpdate(ctx, job)
      try {
        const result = await runDirectAiPlan(ctx, boardId, actor.member.id, prompt, { env, fetchImpl: opts.fetchImpl })
        job.status = 'done'
        job.createdCount = result.createdCount
        job.dependencyCount = result.dependencyCount
        job.summary = result.summary
        job.message = result.summary
      } catch (err) {
        job.status = 'error'
        const msg = err instanceof Error ? err.message : 'The AI provider failed'
        job.message = (scrubSecret(msg, active.apiKey)).slice(0, 1000)
      }
      job.updatedAt = ctx.now().toISOString()
      emitJobUpdate(ctx, job)
      return
    }
    if (!cfg) {
      job.status = 'error'
      job.message =
        active.provider === 'webhook'
          ? 'AI Project Builder webhook is not configured on this server'
          : 'The AI Project Builder is not configured on this server. A workspace admin can connect an AI provider in AI Connectors.'
      job.updatedAt = ctx.now().toISOString()
      emitJobUpdate(ctx, job)
      return
    }
    const rawBody = JSON.stringify(payload)
    const sig = signAiPmWebhookPayload(rawBody, cfg.secret, Math.floor(nowMs / 1000))
    const fetchFn = opts.fetchImpl ?? globalThis.fetch
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), AI_PM_WEBHOOK_TIMEOUT_MS)
      try {
        const res = await fetchFn(cfg.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [aiPmSignatureHeaderName(opts.env ?? process.env)]: sig.header,
          },
          body: rawBody,
          signal: controller.signal,
        })
        if (!res.ok) {
          job.status = 'error'
          job.message = `AI builder webhook returned HTTP ${res.status}`
          job.updatedAt = ctx.now().toISOString()
          emitJobUpdate(ctx, job)
        }
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      job.status = 'error'
      job.message = err instanceof Error && err.name === 'AbortError'
        ? 'Timed out reaching the AI project builder'
        : 'Could not reach the AI project builder webhook'
      job.updatedAt = ctx.now().toISOString()
      emitJobUpdate(ctx, job)
    }
  })()

  return { job: { ...job }, dispatch }
}

export interface AiPmBoardContext {
  boardId: string
  title: string
  lists: { id: string; title: string }[]
  cards: {
    id: string
    listId: string
    title: string
    startDate: string | null
    dueDate: string | null
    parentCardId: string | null
    percentComplete: number
    isMilestone: boolean
    timelineOrder: number | null
  }[]
  dependencies: CardDependency[]
}

export function getAiPmBoardContext(ctx: Ctx, boardId: string): AiPmBoardContext {
  const board = ctx.db.get<BoardRow>('SELECT * FROM boards WHERE id = ?', [boardId])
  if (!board) throw notFound('Board')

  const lists = ctx.db.all<ListRow>(
    'SELECT * FROM lists WHERE board_id = ? AND archived_at IS NULL ORDER BY position, id',
    [boardId],
  )
  const cards = ctx.db.all<CardRow>(
    `SELECT c.* FROM cards c JOIN lists l ON l.id = c.list_id
     WHERE c.board_id = ? AND c.archived_at IS NULL AND l.archived_at IS NULL
     ORDER BY COALESCE(c.timeline_order, 1e12), l.position, c.position`,
    [boardId],
  )
  const deps = ctx.db
    .all<CardDependencyRow>('SELECT * FROM card_dependencies WHERE board_id = ? ORDER BY created_at, id', [boardId])
    .map(dependencyDto)

  return {
    boardId: board.id,
    title: board.title,
    lists: lists.map((l) => ({ id: l.id, title: l.title })),
    cards: cards.map((c) => ({
      id: c.id,
      listId: c.list_id,
      title: c.title,
      startDate: localDay(c.start_at),
      dueDate: localDay(c.due_at),
      parentCardId: c.parent_card_id ?? null,
      percentComplete: c.percent_complete ?? 0,
      isMilestone: !!c.is_milestone,
      timelineOrder: c.timeline_order ?? null,
    })),
    dependencies: deps,
  }
}

export function updateAiPmJobStatus(
  ctx: Ctx,
  input: { requestId: string; status: string; message?: string | null; summary?: string | null },
): AiPmJob {
  const requestId = String(input.requestId ?? '').trim()
  if (!requestId) throw badRequest('requestId is required')
  const job = jobsById.get(requestId)
  if (!job) throw notFound('AI PM job')

  const status = String(input.status ?? '').trim() as AiPmJobStatus
  if (!VALID_JOB_STATUSES.has(status)) {
    throw badRequest('status must be queued, running, done, or error')
  }

  job.status = status
  if (input.message !== undefined) {
    job.message = input.message === null ? null : String(input.message).trim().slice(0, 1000)
  }
  if (input.summary !== undefined) {
    job.summary = input.summary === null ? null : String(input.summary).trim().slice(0, 2000)
  }
  job.updatedAt = ctx.now().toISOString()
  emitJobUpdate(ctx, job)
  return { ...job }
}

function toIsoDate(raw: string | null | undefined, defaultHour: number): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === '') return null
  const s = String(raw).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return dayKeyToIso(s, defaultHour)
  return s
}

function resolveInternalActor(ctx: Ctx, board: BoardRow, memberId?: string | null): Actor {
  if (memberId) {
    const m = ctx.db.get<MemberRow>('SELECT * FROM members WHERE id = ? AND deactivated_at IS NULL', [memberId])
    if (m) return { member: m, clientId: null }
  }
  // Prefer an editor/admin explicitly on the board, then any workspace admin, then any active workspace member.
  const boardMember = ctx.db.get<MemberRow>(
    `SELECT m.* FROM board_members bm JOIN members m ON m.id = bm.member_id
     WHERE bm.board_id = ? AND bm.role IN ('admin', 'member') AND m.deactivated_at IS NULL
     ORDER BY CASE bm.role WHEN 'admin' THEN 0 ELSE 1 END, bm.added_at
     LIMIT 1`,
    [board.id],
  )
  if (boardMember) return { member: boardMember, clientId: null }

  const wsMember = ctx.db.get<MemberRow>(
    `SELECT * FROM members WHERE workspace_id = ? AND deactivated_at IS NULL
     ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, created_at
     LIMIT 1`,
    [board.workspace_id],
  )
  if (wsMember) return { member: wsMember, clientId: null }

  throw badRequest('No active member available to apply AI project actions')
}

export interface ApplyAiPmInput {
  requestId?: string
  boardId: string
  memberId?: string
  actions: AiPmAction[]
  summary?: string
}

export interface ApplyAiPmResult {
  ok: true
  createdCount: number
  updatedCount: number
  dependencyCount: number
  createdCardIds: Record<string, string>
  summary: string
  job: AiPmJob | null
}

export function applyAiPmActions(ctx: Ctx, input: ApplyAiPmInput): ApplyAiPmResult {
  const boardId = String(input.boardId ?? '').trim()
  if (!boardId) throw badRequest('boardId is required')
  const board = ctx.db.get<BoardRow>('SELECT * FROM boards WHERE id = ?', [boardId])
  if (!board) throw notFound('Board')

  const actions = Array.isArray(input.actions) ? input.actions : []
  const job = input.requestId ? jobsById.get(input.requestId) ?? null : null
  const actor = resolveInternalActor(ctx, board, input.memberId ?? job?.memberId ?? null)

  const openLists = ctx.db.all<ListRow>(
    'SELECT * FROM lists WHERE board_id = ? AND archived_at IS NULL ORDER BY position, id',
    [boardId],
  )
  const listIds = new Set(openLists.map((l) => l.id))
  const listByTitle = new Map<string, string>()
  for (const l of openLists) {
    const k = l.title.trim().toLowerCase()
    if (!listByTitle.has(k)) listByTitle.set(k, l.id)
  }

  const resolveListId = (listId?: string, listTitle?: string): string | undefined => {
    if (listId && listIds.has(listId)) return listId
    if (listTitle) {
      const hit = listByTitle.get(listTitle.trim().toLowerCase())
      if (hit) return hit
    }
    return undefined
  }

  const keyToCardId = new Map<string, string>()
  const createdCardIds: Record<string, string> = {}
  let createdCount = 0
  let updatedCount = 0
  let dependencyCount = 0
  let milestoneCount = 0

  for (const action of actions) {
    if (!action || typeof action !== 'object') continue
    if (action.type === 'create_task') {
      const parentCardId =
        action.parentCardId ??
        (action.parentKey ? keyToCardId.get(action.parentKey) ?? null : null)
      const listId = resolveListId(action.listId, action.listTitle)
      const card = createTimelineTask(ctx, actor, boardId, {
        title: action.title,
        listId,
        parentCardId,
        startAt: toIsoDate(action.startDate, 9),
        dueAt: toIsoDate(action.dueDate, 17),
        durationDays: action.durationDays,
        percentComplete: action.percentComplete,
        isMilestone: action.isMilestone,
      })
      if (action.description && String(action.description).trim()) {
        updateCard(ctx, actor, card.id, { description: String(action.description).trim().slice(0, 50000) })
      }
      if (action.key) {
        keyToCardId.set(action.key, card.id)
        createdCardIds[action.key] = card.id
      }
      createdCount++
      if (card.isMilestone) milestoneCount++
    } else if (action.type === 'update_task') {
      const targetId = keyToCardId.get(action.cardId) ?? action.cardId
      if (!targetId) throw badRequest('update_task requires cardId')
      const targetListId = resolveListId(action.listId, action.listTitle)
      if (targetListId) {
        const existing = ctx.db.get<CardRow>('SELECT * FROM cards WHERE id = ? AND board_id = ?', [targetId, boardId])
        if (existing && existing.list_id !== targetListId) {
          moveCard(ctx, actor, targetId, { listId: targetListId, index: 1e9 })
        }
      }
      const patch: Parameters<typeof updateCard>[3] = {}
      if (action.title !== undefined) patch.title = action.title
      if (action.parentCardId !== undefined) {
        patch.parentCardId =
          action.parentCardId === null ? null : (keyToCardId.get(action.parentCardId) ?? action.parentCardId)
      }
      if (action.startDate !== undefined) patch.startAt = toIsoDate(action.startDate, 9)
      if (action.dueDate !== undefined) patch.dueAt = toIsoDate(action.dueDate, 17)
      if (action.percentComplete !== undefined) patch.percentComplete = action.percentComplete
      if (action.isMilestone !== undefined) patch.isMilestone = action.isMilestone
      if (Object.keys(patch).length > 0 || !targetListId) {
        updateCard(ctx, actor, targetId, patch)
      }
      updatedCount++
    } else if (action.type === 'add_dependency') {
      const predecessorCardId =
        action.predecessorCardId ??
        (action.predecessorKey ? keyToCardId.get(action.predecessorKey) : undefined) ??
        ''
      const successorCardId =
        action.successorCardId ??
        (action.successorKey ? keyToCardId.get(action.successorKey) : undefined) ??
        ''
      createDependency(ctx, actor, boardId, {
        predecessorCardId,
        successorCardId,
        depType: action.depType,
        lagDays: action.lagDays,
        autoSchedule: action.autoSchedule === true,
      })
      dependencyCount++
    } else if (action.type === 'remove_dependency') {
      deleteDependency(ctx, actor, boardId, action.dependencyId)
    } else {
      throw badRequest(`Unknown AI PM action type: ${String((action as { type?: unknown }).type)}`)
    }
  }

  const parts: string[] = []
  if (createdCount > 0) {
    const taskCount = createdCount - milestoneCount
    if (taskCount > 0) parts.push(`created ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`)
    if (milestoneCount > 0) parts.push(`${milestoneCount} ${milestoneCount === 1 ? 'milestone' : 'milestones'}`)
  }
  if (updatedCount > 0) parts.push(`updated ${updatedCount} ${updatedCount === 1 ? 'task' : 'tasks'}`)
  if (dependencyCount > 0) parts.push(`linked ${dependencyCount} ${dependencyCount === 1 ? 'dependency' : 'dependencies'}`)
  const defaultSummary = parts.length > 0 ? parts.join(', ').replace(/^./, (ch) => ch.toUpperCase()) : 'No changes applied'
  const summary = (input.summary && String(input.summary).trim()) || defaultSummary

  if (job && job.boardId === boardId) {
    job.status = 'done'
    job.createdCount = createdCount
    job.updatedCount = updatedCount
    job.dependencyCount = dependencyCount
    job.summary = summary
    job.message = summary
    job.updatedAt = ctx.now().toISOString()
    emitJobUpdate(ctx, job)
  }

  // Broadcast a board-level refresh so every open Timeline and Gantt tab updates immediately.
  ctx.bus.publish({ type: 'board', boardId, clientId: null })

  return {
    ok: true,
    createdCount,
    updatedCount,
    dependencyCount,
    createdCardIds,
    summary,
    job: job ? { ...job } : null,
  }
}
