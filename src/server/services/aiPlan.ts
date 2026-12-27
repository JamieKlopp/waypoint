import type { Ctx } from '../context'
import type { DependencyType } from '../../shared/types'
import { badRequest } from '../util/errors'
import { createList } from './lists'
import { createChecklist, createCheckItem } from './checklists'
import { createLabel } from './boards'
import { setCardLabel, updateCard } from './cards'
import { createDependency, createTimelineTask } from './timeline'
import { getAiPmBoardContext } from './aiPm'
import type { Actor, BoardRow, ListRow, MemberRow } from './rows'
import {
  AiProviderError,
  generateWithProvider,
  providerMeta,
  resolveAiProvider,
  type AiCallOptions,
  type DirectAiProviderId,
} from './aiProviders'

/**
 * In-app BYOAI generation for the AI Project Builder. When a direct provider (Gemini, OpenAI,
 * Anthropic, xAI, or Ollama) is active, Woodstack asks that provider for a strict JSON plan and
 * applies it to the board in one transaction.
 */

export const AI_PLAN_LIMITS = { lists: 20, cardsPerList: 100, cards: 200, checklistItems: 50, dependencies: 400 }

export interface AiPlanCard {
  title: string
  description?: string
  startDate?: string
  dueDate?: string
  priority?: string
  checklist?: string[]
}

export interface AiPlanList {
  title: string
  cards: AiPlanCard[]
}

export interface AiPlanDependency {
  fromTitle: string
  toTitle: string
  type: DependencyType
  lagDays: number
}

export interface AiPlan {
  summary: string | null
  lists: AiPlanList[]
  dependencies: AiPlanDependency[]
}

export const AI_PLAN_SYSTEM_PROMPT = [
  'You are the Woodstack AI Project Builder. Turn the user request into a project plan for a Kanban board with a timeline.',
  'Respond with ONE JSON object and nothing else: no markdown, no code fences, no commentary.',
  'The JSON must match this shape exactly:',
  '{',
  '  "summary": string,',
  '  "lists": [',
  '    {',
  '      "title": string,',
  '      "cards": [',
  '        {',
  '          "title": string,',
  '          "description": string (optional),',
  '          "startDate": "YYYY-MM-DD" (optional),',
  '          "dueDate": "YYYY-MM-DD" (optional),',
  '          "priority": "low" | "medium" | "high" | "urgent" (optional),',
  '          "checklist": [string] (optional)',
  '        }',
  '      ]',
  '    }',
  '  ],',
  '  "dependencies": [',
  '    { "fromTitle": string, "toTitle": string, "type": "FS" | "SS" | "FF" | "SF" (optional, default "FS"), "lagDays": integer (optional, default 0) }',
  '  ] (optional)',
  '}',
  'Rules:',
  '- Each list is a phase or column. Reuse an existing list title from the board context when it fits.',
  '- Every card title must be unique across the whole plan, because dependencies refer to cards by title.',
  '- "fromTitle" is the predecessor card and "toTitle" is the successor card. Both must be titles of cards in "lists" or of existing cards on the board.',
  '- Dependencies must not form a loop.',
  '- Dates must be real calendar dates in YYYY-MM-DD form, and startDate must not be after dueDate.',
  '- Keep the plan focused: at most 12 lists and 60 cards.',
].join('\n')

export function buildAiPlanUserPrompt(
  prompt: string,
  board: { title: string; lists: { title: string }[]; cards: { title: string }[] },
  today: string,
): string {
  const lists = board.lists.map((l) => l.title).slice(0, 50)
  const cards = board.cards.map((c) => c.title).slice(0, 150)
  return [
    `Today is ${today}.`,
    `Board: ${board.title}`,
    `Existing lists: ${lists.length ? JSON.stringify(lists) : '(none)'}`,
    `Existing cards: ${cards.length ? JSON.stringify(cards) : '(none)'}`,
    '',
    'User request:',
    prompt,
  ].join('\n')
}

/** Removes markdown code fences and surrounding prose, returning the JSON object text. */
export function extractJsonObject(raw: string): string {
  let s = String(raw ?? '').trim()
  const fence = s.match(/```(?:json|JSON)?\s*([\s\S]*?)```/)
  if (fence) s = fence[1].trim()
  if (s.startsWith('{') && s.endsWith('}')) return s
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start >= 0 && end > start) return s.slice(start, end + 1)
  return s
}

function fail(path: string, why: string): never {
  throw badRequest(`The AI response was not a valid project plan: ${path} ${why}`)
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function reqTitle(v: unknown, path: string, max = 512): string {
  if (typeof v !== 'string') fail(path, 'must be a string')
  const s = v.trim()
  if (!s) fail(path, 'must not be empty')
  if (s.length > max) fail(path, `must be at most ${max} characters`)
  return s
}

function optString(v: unknown, path: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') fail(path, 'must be a string')
  const s = v.trim()
  if (!s) return undefined
  if (s.length > max) fail(path, `must be at most ${max} characters`)
  return s
}

function optDate(v: unknown, path: string): string | undefined {
  const s = optString(v, path, 40)
  if (s === undefined) return undefined
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/)
  if (!m) fail(path, 'must be a date in YYYY-MM-DD form')
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) fail(path, 'is not a real calendar date')
  return `${m[1]}-${m[2]}-${m[3]}`
}

const PRIORITIES = new Set(['low', 'medium', 'high', 'urgent'])

/** Parses and strictly validates a model response into an AiPlan. Throws a 400 HttpError on any problem. */
export function parseAiPlan(raw: string): AiPlan {
  let data: unknown
  try {
    data = JSON.parse(extractJsonObject(raw))
  } catch {
    throw badRequest('The AI response was not valid JSON')
  }
  if (!isObj(data)) fail('response', 'must be a JSON object')
  const summary = optString(data.summary, 'summary', 2000) ?? null
  if (!Array.isArray(data.lists)) fail('lists', 'must be an array')
  if (data.lists.length === 0) fail('lists', 'must contain at least one list')
  if (data.lists.length > AI_PLAN_LIMITS.lists) fail('lists', `must contain at most ${AI_PLAN_LIMITS.lists} lists`)

  let cardTotal = 0
  const lists: AiPlanList[] = data.lists.map((l: unknown, i: number) => {
    const lp = `lists[${i}]`
    if (!isObj(l)) fail(lp, 'must be an object')
    const title = reqTitle(l.title, `${lp}.title`)
    const rawCards = l.cards === undefined || l.cards === null ? [] : l.cards
    if (!Array.isArray(rawCards)) fail(`${lp}.cards`, 'must be an array')
    if (rawCards.length > AI_PLAN_LIMITS.cardsPerList) fail(`${lp}.cards`, `must contain at most ${AI_PLAN_LIMITS.cardsPerList} cards`)
    const cards: AiPlanCard[] = rawCards.map((c: unknown, j: number) => {
      const cp = `${lp}.cards[${j}]`
      if (!isObj(c)) fail(cp, 'must be an object')
      cardTotal++
      const card: AiPlanCard = { title: reqTitle(c.title, `${cp}.title`) }
      const description = optString(c.description, `${cp}.description`, 20000)
      if (description) card.description = description
      const startDate = optDate(c.startDate, `${cp}.startDate`)
      if (startDate) card.startDate = startDate
      const dueDate = optDate(c.dueDate, `${cp}.dueDate`)
      if (dueDate) card.dueDate = dueDate
      if (startDate && dueDate && startDate > dueDate) fail(cp, 'has startDate after dueDate')
      const priority = optString(c.priority, `${cp}.priority`, 20)
      if (priority) {
        const p = priority.toLowerCase()
        if (!PRIORITIES.has(p)) fail(`${cp}.priority`, 'must be low, medium, high, or urgent')
        card.priority = p
      }
      if (c.checklist !== undefined && c.checklist !== null) {
        if (!Array.isArray(c.checklist)) fail(`${cp}.checklist`, 'must be an array of strings')
        if (c.checklist.length > AI_PLAN_LIMITS.checklistItems) fail(`${cp}.checklist`, `must contain at most ${AI_PLAN_LIMITS.checklistItems} items`)
        const items = c.checklist.map((it: unknown, k: number) => reqTitle(it, `${cp}.checklist[${k}]`, 1000))
        if (items.length) card.checklist = items
      }
      return card
    })
    return { title, cards }
  })
  if (cardTotal === 0) fail('lists', 'must contain at least one card')
  if (cardTotal > AI_PLAN_LIMITS.cards) fail('lists', `must contain at most ${AI_PLAN_LIMITS.cards} cards in total`)

  const dependencies: AiPlanDependency[] = []
  if (data.dependencies !== undefined && data.dependencies !== null) {
    if (!Array.isArray(data.dependencies)) fail('dependencies', 'must be an array')
    if (data.dependencies.length > AI_PLAN_LIMITS.dependencies) fail('dependencies', `must contain at most ${AI_PLAN_LIMITS.dependencies} entries`)
    data.dependencies.forEach((d: unknown, i: number) => {
      const dp = `dependencies[${i}]`
      if (!isObj(d)) fail(dp, 'must be an object')
      const fromTitle = reqTitle(d.fromTitle, `${dp}.fromTitle`)
      const toTitle = reqTitle(d.toTitle, `${dp}.toTitle`)
      let type: DependencyType = 'FS'
      if (d.type !== undefined && d.type !== null && d.type !== '') {
        const t = String(d.type).trim().toUpperCase()
        if (!['FS', 'SS', 'FF', 'SF'].includes(t)) fail(`${dp}.type`, 'must be FS, SS, FF, or SF')
        type = t as DependencyType
      }
      let lagDays = 0
      if (d.lagDays !== undefined && d.lagDays !== null) {
        if (typeof d.lagDays !== 'number' || !Number.isInteger(d.lagDays)) fail(`${dp}.lagDays`, 'must be an integer')
        if (Math.abs(d.lagDays) > 3650) fail(`${dp}.lagDays`, 'is out of range')
        lagDays = d.lagDays
      }
      dependencies.push({ fromTitle, toTitle, type, lagDays })
    })
  }
  return { summary, lists, dependencies }
}

const PRIORITY_COLORS: Record<string, string> = { urgent: 'red', high: 'orange', medium: 'yellow', low: 'green' }
const PRIORITY_NAMES: Record<string, string> = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' }

export interface ApplyAiPlanResult {
  listCount: number
  createdCount: number
  checklistCount: number
  dependencyCount: number
  skippedDependencies: number
  summary: string
}

function actorForMember(ctx: Ctx, memberId: string): Actor {
  const m = ctx.db.get<MemberRow>('SELECT * FROM members WHERE id = ?', [memberId])
  if (!m) throw badRequest('The member who started this AI job no longer exists')
  return { member: m, clientId: null }
}

/**
 * Creates the plan's lists, cards, checklists, priority labels, and dependencies on the board inside
 * one SQLite transaction, then broadcasts a board refresh. Any failure rolls everything back.
 */
export function applyAiPlan(ctx: Ctx, boardId: string, memberId: string, plan: AiPlan): ApplyAiPlanResult {
  const board = ctx.db.get<BoardRow>('SELECT * FROM boards WHERE id = ?', [boardId])
  if (!board) throw badRequest('Board not found')
  const actor = actorForMember(ctx, memberId)

  const result = ctx.db.tx(() => {
    const openLists = ctx.db.all<ListRow>(
      'SELECT * FROM lists WHERE board_id = ? AND archived_at IS NULL ORDER BY position, id',
      [boardId],
    )
    const listByTitle = new Map<string, string>()
    for (const l of openLists) {
      const k = l.title.trim().toLowerCase()
      if (!listByTitle.has(k)) listByTitle.set(k, l.id)
    }

    // Existing cards can be dependency endpoints too.
    const cardByTitle = new Map<string, string>()
    for (const c of ctx.db.all<{ id: string; title: string }>(
      'SELECT id, title FROM cards WHERE board_id = ? AND archived_at IS NULL ORDER BY created_at, id',
      [boardId],
    )) {
      const k = c.title.trim().toLowerCase()
      if (!cardByTitle.has(k)) cardByTitle.set(k, c.id)
    }

    let listCount = 0
    let createdCount = 0
    let checklistCount = 0
    let dependencyCount = 0
    let skippedDependencies = 0

    for (const list of plan.lists) {
      const key = list.title.toLowerCase()
      let listId = listByTitle.get(key)
      if (!listId) {
        listId = createList(ctx, actor, boardId, { title: list.title }).id
        listByTitle.set(key, listId)
        listCount++
      }
      for (const c of list.cards) {
        const card = createTimelineTask(ctx, actor, boardId, {
          title: c.title,
          listId,
          startAt: c.startDate,
          dueAt: c.dueDate,
        })
        createdCount++
        if (c.description) updateCard(ctx, actor, card.id, { description: c.description })
        const titleKey = c.title.toLowerCase()
        cardByTitle.set(titleKey, card.id)
        if (c.priority) {
          const name = PRIORITY_NAMES[c.priority]
          let label = ctx.db.get<{ id: string }>('SELECT id FROM labels WHERE board_id = ? AND lower(name) = lower(?)', [boardId, name])
          if (!label) {
            const created = createLabel(ctx, actor, boardId, { name, color: PRIORITY_COLORS[c.priority] }) as { id: string }
            label = { id: created.id }
          }
          setCardLabel(ctx, actor, card.id, label.id, true)
        }
        if (c.checklist?.length) {
          const cl = createChecklist(ctx, actor, card.id, { title: 'Checklist' })
          for (const item of c.checklist) createCheckItem(ctx, actor, cl.id, { text: item })
          checklistCount++
        }
      }
    }

    const seen = new Set<string>()
    for (const d of plan.dependencies) {
      const pred = cardByTitle.get(d.fromTitle.toLowerCase())
      const succ = cardByTitle.get(d.toTitle.toLowerCase())
      if (!pred || !succ || pred === succ) {
        skippedDependencies++
        continue
      }
      const sig = pred + '>' + succ
      if (seen.has(sig)) {
        skippedDependencies++
        continue
      }
      seen.add(sig)
      try {
        createDependency(ctx, actor, boardId, {
          predecessorCardId: pred,
          successorCardId: succ,
          depType: d.type,
          lagDays: d.lagDays,
          autoSchedule: false,
        })
        dependencyCount++
      } catch (err) {
        // Duplicate or circular links from the model are skipped rather than failing the whole plan.
        if (err && typeof err === 'object' && (err as { status?: number }).status === 400) skippedDependencies++
        else throw err
      }
    }

    const parts: string[] = []
    if (listCount) parts.push(`${listCount} ${listCount === 1 ? 'list' : 'lists'}`)
    parts.push(`${createdCount} ${createdCount === 1 ? 'card' : 'cards'}`)
    if (checklistCount) parts.push(`${checklistCount} ${checklistCount === 1 ? 'checklist' : 'checklists'}`)
    if (dependencyCount) parts.push(`${dependencyCount} ${dependencyCount === 1 ? 'dependency' : 'dependencies'}`)
    const counts = 'Created ' + parts.join(', ')
    const summary = plan.summary ? `${plan.summary} (${counts})` : counts
    return { listCount, createdCount, checklistCount, dependencyCount, skippedDependencies, summary }
  })

  ctx.bus.publish({ type: 'board', boardId, clientId: null })
  return result
}

export interface DirectGenerationResult extends ApplyAiPlanResult {
  provider: DirectAiProviderId
  model: string | null
}

/** Calls the active direct provider for a plan and applies it to the board. */
export async function runDirectAiPlan(
  ctx: Ctx,
  boardId: string,
  memberId: string,
  prompt: string,
  opts: AiCallOptions & { env?: NodeJS.ProcessEnv } = {},
): Promise<DirectGenerationResult> {
  const env = opts.env ?? process.env
  const resolved = resolveAiProvider(ctx, env)
  const provider = resolved.provider
  if (provider !== 'gemini' && provider !== 'openai' && provider !== 'anthropic' && provider !== 'xai' && provider !== 'ollama') {
    throw new AiProviderError('No direct AI provider is active')
  }
  if (resolved.keyUnreadable) {
    throw new AiProviderError('The saved AI API key could not be decrypted. An admin should save it again in AI Connectors.')
  }
  if (!resolved.ready) {
    throw new AiProviderError(`${providerMeta(provider).label} is selected but no API key is saved`)
  }
  const board = getAiPmBoardContext(ctx, boardId)
  const today = ctx.now().toISOString().slice(0, 10)
  const text = await generateWithProvider(
    {
      provider,
      model: resolved.model,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      system: AI_PLAN_SYSTEM_PROMPT,
      user: buildAiPlanUserPrompt(prompt, board, today),
    },
    { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs ?? 120_000 },
  )
  const plan = parseAiPlan(text)
  const applied = applyAiPlan(ctx, boardId, memberId, plan)
  return { ...applied, provider, model: resolved.model }
}
