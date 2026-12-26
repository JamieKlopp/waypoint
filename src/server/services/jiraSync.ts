import { createHash, timingSafeEqual } from 'node:crypto'
import type { Ctx } from '../context'
import { jiraConfigured } from '../config'
import { HttpError, badRequest, notFound } from '../util/errors'
import type { BoardJiraSettings, JiraLink } from '../../shared/types'
import { newId } from '../util/ids'
import { createJiraClient, issueKeyFrom, plainDescription, type JiraClient, type JiraIssue } from '../jira/client'
import { logActivity } from './activity'
import { cardWithAccess, createCard, getCardRow, moveCard, updateCard } from './cards'
import { createBoard } from './boards'
import { requireBoardAccess } from './permissions'
import type { Actor, MemberRow } from './rows'

function clientOf(ctx: Ctx): JiraClient {
  const client = createJiraClient(ctx.config)
  if (!client) throw new Error('Jira is not configured')
  return client
}

export function assertJira(ctx: Ctx): void {
  if (!jiraConfigured(ctx.config)) throw new HttpError(404, 'jira_off', 'Jira is not configured')
}

function publish(ctx: Ctx, actor: Actor | null, boardId: string, cardId?: string) {
  ctx.bus.publish({ type: 'board', boardId, cardId, clientId: actor?.clientId ?? null })
}

function dueDateOnly(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function remember(ctx: Ctx, cardId: string, issue: JiraIssue, actorId: string | null): string {
  const existing = ctx.db.get<{ id: string }>('SELECT id FROM jira_links WHERE card_id = ? AND issue_key = ?', [cardId, issue.key])
  const at = ctx.now().toISOString()
  if (existing) {
    ctx.db.run(
      `UPDATE jira_links SET issue_id = ?, summary = ?, status_name = ?, status_category = ?, assignee_name = ?,
         due_at = ?, priority = ?, issue_url = ?, fetched_at = ? WHERE id = ?`,
      [issue.id, issue.summary, issue.status, issue.statusCategory, issue.assignee, issue.dueAt, issue.priority, issue.url, at, existing.id],
    )
    return existing.id
  }
  const id = newId('jr')
  ctx.db.run(
    `INSERT INTO jira_links (id, card_id, issue_key, issue_id, summary, status_name, status_category, assignee_name,
       due_at, priority, issue_url, fetched_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, cardId, issue.key, issue.id, issue.summary, issue.status, issue.statusCategory, issue.assignee, issue.dueAt, issue.priority, issue.url, at, actorId, at],
  )
  return id
}

function linkDto(ctx: Ctx, id: string): JiraLink {
  const row = ctx.db.get<{
    id: string
    issue_key: string
    summary: string | null
    status_name: string | null
    status_category: string | null
    assignee_name: string | null
    due_at: string | null
    priority: string | null
    issue_url: string | null
    fetched_at: string | null
  }>('SELECT * FROM jira_links WHERE id = ?', [id])
  if (!row) throw notFound('Jira link')
  return {
    id: row.id,
    issueKey: row.issue_key,
    summary: row.summary,
    status: row.status_name,
    statusCategory: row.status_category,
    assignee: row.assignee_name,
    dueAt: row.due_at,
    priority: row.priority,
    url: row.issue_url,
    fetchedAt: row.fetched_at,
  }
}

export async function testJira(ctx: Ctx): Promise<{ ok: true; displayName: string }> {
  assertJira(ctx)
  const me = await clientOf(ctx).test()
  return { ok: true, displayName: me.displayName }
}

export async function jiraProjects(ctx: Ctx) {
  assertJira(ctx)
  return clientOf(ctx).projects()
}

export async function jiraIssueTypes(ctx: Ctx, projectKey: string) {
  assertJira(ctx)
  if (!/^[A-Z][A-Z0-9_]{1,16}$/i.test(projectKey)) throw badRequest('That project key does not look right')
  return clientOf(ctx).issueTypes(projectKey.toUpperCase())
}

export async function linkJiraIssue(ctx: Ctx, actor: Actor, cardId: string, raw: string): Promise<JiraLink> {
  assertJira(ctx)
  const { card } = cardWithAccess(ctx, actor.member, cardId, 'edit')
  const key = issueKeyFrom(raw)
  if (!key) throw badRequest('Enter a Jira issue key, such as CAB-12, or the issue URL')
  const issue = await clientOf(ctx).getIssue(key)
  const id = remember(ctx, card.id, issue, actor.member.id)
  logActivity(ctx, {
    boardId: card.board_id,
    cardId: card.id,
    memberId: actor.member.id,
    type: 'jira_linked',
    data: { key: issue.key, summary: issue.summary },
  })
  publish(ctx, actor, card.board_id, card.id)
  return linkDto(ctx, id)
}

export async function refreshJiraLinks(ctx: Ctx, actor: Actor, cardId: string): Promise<JiraLink[]> {
  assertJira(ctx)
  const { card } = cardWithAccess(ctx, actor.member, cardId, 'view')
  const rows = ctx.db.all<{ id: string; issue_key: string }>('SELECT id, issue_key FROM jira_links WHERE card_id = ?', [card.id])
  const client = clientOf(ctx)
  for (const row of rows) {
    const issue = await client.getIssue(row.issue_key)
    remember(ctx, card.id, issue, null)
  }
  publish(ctx, actor, card.board_id, card.id)
  return rows.map((row) => linkDto(ctx, row.id))
}

export function unlinkJira(ctx: Ctx, actor: Actor, linkId: string): void {
  assertJira(ctx)
  const row = ctx.db.get<{ id: string; card_id: string; issue_key: string }>('SELECT * FROM jira_links WHERE id = ?', [linkId])
  if (!row) throw notFound('Jira link')
  const { card } = cardWithAccess(ctx, actor.member, row.card_id, 'edit')
  ctx.db.run('DELETE FROM jira_links WHERE id = ?', [linkId])
  logActivity(ctx, {
    boardId: card.board_id,
    cardId: card.id,
    memberId: actor.member.id,
    type: 'jira_unlinked',
    data: { key: row.issue_key },
  })
  publish(ctx, actor, card.board_id, card.id)
}

export async function createJiraIssue(
  ctx: Ctx,
  actor: Actor,
  cardId: string,
  input: { projectKey: string; issueType: string },
): Promise<JiraLink> {
  assertJira(ctx)
  const { card } = cardWithAccess(ctx, actor.member, cardId, 'edit')
  if (!/^[A-Z][A-Z0-9_]{1,16}$/i.test(input.projectKey)) throw badRequest('Choose a Jira project')
  if (!input.issueType.trim()) throw badRequest('Choose an issue type')
  const issue = await clientOf(ctx).createIssue({
    projectKey: input.projectKey.toUpperCase(),
    issueType: input.issueType.trim().slice(0, 80),
    summary: card.title,
    description: plainDescription(card.description),
    dueDate: dueDateOnly(card.due_at),
  })
  const id = remember(ctx, card.id, issue, actor.member.id)
  logActivity(ctx, {
    boardId: card.board_id,
    cardId: card.id,
    memberId: actor.member.id,
    type: 'jira_created',
    data: { key: issue.key, summary: issue.summary },
  })
  publish(ctx, actor, card.board_id, card.id)
  return linkDto(ctx, id)
}

export function saveBoardJira(ctx: Ctx, actor: Actor, boardId: string, input: Partial<BoardJiraSettings>): BoardJiraSettings {
  assertJira(ctx)
  requireBoardAccess(ctx, actor.member, boardId, 'admin')
  const current = ctx.db.get<{ project_key: string | null; jql: string | null; sync_enabled: number; status_map: string }>(
    'SELECT * FROM board_jira WHERE board_id = ?',
    [boardId],
  )
  const projectKey = input.projectKey === undefined ? current?.project_key ?? null : input.projectKey?.trim() || null
  if (projectKey && !/^[A-Z][A-Z0-9_]{1,16}$/i.test(projectKey)) throw badRequest('That project key does not look right')
  const jql = input.jql === undefined ? current?.jql ?? null : input.jql?.trim().slice(0, 500) || null
  const syncEnabled = input.syncEnabled === undefined ? !!current?.sync_enabled : input.syncEnabled
  const statusMap = input.statusMap === undefined ? current?.status_map ?? '{}' : JSON.stringify(cleanMap(input.statusMap))
  const at = ctx.now().toISOString()
  ctx.db.run(
    `INSERT INTO board_jira (board_id, project_key, jql, sync_enabled, status_map, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(board_id) DO UPDATE SET project_key = excluded.project_key, jql = excluded.jql,
       sync_enabled = excluded.sync_enabled, status_map = excluded.status_map, updated_at = excluded.updated_at`,
    [boardId, projectKey ? projectKey.toUpperCase() : null, jql, syncEnabled ? 1 : 0, statusMap, at],
  )
  publish(ctx, actor, boardId)
  return {
    projectKey: projectKey ? projectKey.toUpperCase() : null,
    jql,
    syncEnabled,
    statusMap: JSON.parse(statusMap) as Record<string, string>,
  }
}

function cleanMap(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(map)) {
    if (typeof value !== 'string') continue
    const name = value.trim().slice(0, 80)
    if (name) out[key.slice(0, 80)] = name
  }
  return out
}

function statusMap(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {}
  try {
    return cleanMap(JSON.parse(raw) as Record<string, string>)
  } catch {
    return {}
  }
}

/** After a person moves a card, transition linked issues when this board syncs that list. */
export async function pushCardStatus(ctx: Ctx, actor: Actor, cardId: string): Promise<void> {
  if (!jiraConfigured(ctx.config)) return
  const card = getCardRow(ctx, cardId)
  const cfg = ctx.db.get<{ sync_enabled: number; status_map: string }>('SELECT sync_enabled, status_map FROM board_jira WHERE board_id = ?', [
    card.board_id,
  ])
  if (!cfg?.sync_enabled) return
  const wanted = statusMap(cfg.status_map)[card.list_id]
  if (!wanted) return
  const links = ctx.db.all<{ id: string; issue_key: string; status_name: string | null }>(
    'SELECT id, issue_key, status_name FROM jira_links WHERE card_id = ?',
    [card.id],
  )
  const client = clientOf(ctx)
  for (const link of links) {
    if (link.status_name && link.status_name.toLowerCase() === wanted.toLowerCase()) continue
    try {
      const options = await client.transitions(link.issue_key)
      const match = options.find((option) => option.to.toLowerCase() === wanted.toLowerCase() || option.name.toLowerCase() === wanted.toLowerCase())
      if (!match) continue
      await client.transition(link.issue_key, match.id)
      const issue = await client.getIssue(link.issue_key)
      remember(ctx, card.id, issue, actor.member.id)
    } catch (err) {
      console.error(`Jira transition failed for ${link.issue_key}: ${err instanceof Error ? err.message : 'error'}`)
    }
  }
  publish(ctx, actor, card.board_id, card.id)
}

function boardActor(ctx: Ctx, boardId: string): Actor | null {
  const member = ctx.db.get<MemberRow>(
    `SELECT m.* FROM board_members bm JOIN members m ON m.id = bm.member_id
     WHERE bm.board_id = ? AND bm.role = 'admin' AND m.deactivated_at IS NULL LIMIT 1`,
    [boardId],
  )
  return member ? { member, clientId: null } : null
}

function listForStatus(ctx: Ctx, boardId: string, map: Record<string, string>, status: string): string | null {
  const wanted = status.toLowerCase()
  for (const [listId, name] of Object.entries(map)) {
    if (name.toLowerCase() === wanted) {
      const list = ctx.db.get('SELECT id FROM lists WHERE id = ? AND board_id = ? AND archived_at IS NULL', [listId, boardId])
      if (list) return listId
    }
  }
  return null
}

async function moveForStatus(ctx: Ctx, boardId: string, cardId: string, status: string, map: Record<string, string>): Promise<boolean> {
  const listId = listForStatus(ctx, boardId, map, status)
  if (!listId) return false
  const card = getCardRow(ctx, cardId)
  if (card.list_id === listId || card.archived_at) return false
  const actor = boardActor(ctx, boardId)
  if (!actor) return false
  moveCard(ctx, actor, cardId, { listId, index: 0 })
  return true
}

export async function applyJiraWebhook(ctx: Ctx, secret: string | undefined, payload: unknown): Promise<{ moved: number }> {
  if (!jiraConfigured(ctx.config) || !ctx.config.jira.webhookSecret) throw notFound('Webhook')
  if (!webhookSecretOk(secret, ctx.config.jira.webhookSecret)) throw notFound('Webhook')
  const body = payload && typeof payload === 'object' ? (payload as { issue?: { key?: string; fields?: { status?: { name?: string } } } }) : {}
  const key = body.issue?.key ? issueKeyFrom(body.issue.key) : null
  const status = body.issue?.fields?.status?.name
  if (!key || !status) return { moved: 0 }
  const links = ctx.db.all<{ id: string; card_id: string; board_id: string; status_map: string }>(
    `SELECT jl.id, jl.card_id, c.board_id, bj.status_map
     FROM jira_links jl
     JOIN cards c ON c.id = jl.card_id
     JOIN board_jira bj ON bj.board_id = c.board_id AND bj.sync_enabled = 1
     WHERE jl.issue_key = ?`,
    [key],
  )
  let moved = 0
  for (const link of links) {
    const issue = { id: '', key, summary: '', status, statusCategory: '', assignee: null, dueAt: null, priority: null, url: '' }
    remember(ctx, link.card_id, { ...issue, url: `${ctx.config.jira.baseUrl}/browse/${key}` }, null)
    if (await moveForStatus(ctx, link.board_id, link.card_id, status, statusMap(link.status_map))) moved++
  }
  return { moved }
}

/** Pulls linked issue statuses for boards that opted into sync. Safe to call from the timer. */
export async function pollJira(ctx: Ctx): Promise<number> {
  if (!jiraConfigured(ctx.config)) return 0
  const boards = ctx.db.all<{ board_id: string; status_map: string }>('SELECT board_id, status_map FROM board_jira WHERE sync_enabled = 1')
  const client = clientOf(ctx)
  let moved = 0
  for (const board of boards) {
    const links = ctx.db.all<{ id: string; card_id: string; issue_key: string }>(
      `SELECT jl.id, jl.card_id, jl.issue_key FROM jira_links jl JOIN cards c ON c.id = jl.card_id
       WHERE c.board_id = ? AND c.archived_at IS NULL`,
      [board.board_id],
    )
    const map = statusMap(board.status_map)
    for (const link of links) {
      try {
        const issue = await client.getIssue(link.issue_key)
        remember(ctx, link.card_id, issue, null)
        if (await moveForStatus(ctx, board.board_id, link.card_id, issue.status, map)) moved++
      } catch (err) {
        console.error(`Jira poll skipped ${link.issue_key}: ${err instanceof Error ? err.message : 'error'}`)
      }
    }
  }
  return moved
}

export async function importJira(
  ctx: Ctx,
  actor: Actor,
  input: { boardId?: string; projectKey?: string; jql?: string; title?: string },
): Promise<{ boardId: string; created: number; updated: number }> {
  assertJira(ctx)
  const projectKey = input.projectKey?.trim().toUpperCase()
  if (projectKey && !/^[A-Z][A-Z0-9_]{1,16}$/.test(projectKey)) throw badRequest('That project key does not look right')
  const jql = input.jql?.trim().slice(0, 500) || (projectKey ? `project = ${projectKey} ORDER BY created DESC` : '')
  if (!jql) throw badRequest('Choose a Jira project or a JQL filter')
  let boardId = input.boardId
  if (boardId) requireBoardAccess(ctx, actor.member, boardId, 'edit')
  else {
    const board = createBoard(ctx, actor, { title: input.title?.trim() || projectKey || 'Jira import', template: 'standard' })
    boardId = board.id
  }
  const issues = await clientOf(ctx).search(jql, 100)
  const mapRow = ctx.db.get<{ status_map: string }>('SELECT status_map FROM board_jira WHERE board_id = ?', [boardId])
  const map = statusMap(mapRow?.status_map)
  const lists = ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM lists WHERE board_id = ? AND archived_at IS NULL ORDER BY position', [
    boardId,
  ])
  let created = 0
  let updated = 0
  for (const issue of issues) {
    const linked = ctx.db.get<{ card_id: string }>(
      `SELECT jl.card_id FROM jira_links jl JOIN cards c ON c.id = jl.card_id WHERE jl.issue_key = ? AND c.board_id = ?`,
      [issue.key, boardId],
    )
    if (linked) {
      updateCard(ctx, actor, linked.card_id, { title: issue.summary, dueAt: issue.dueAt ? `${issue.dueAt}T17:00:00` : null })
      remember(ctx, linked.card_id, issue, actor.member.id)
      await moveForStatus(ctx, boardId, linked.card_id, issue.status, map)
      updated++
      continue
    }
    const listId = listForStatus(ctx, boardId, map, issue.status) || lists[0]?.id
    if (!listId) continue
    const card = createCard(ctx, actor, listId, { title: issue.summary || issue.key })
    if (issue.dueAt) updateCard(ctx, actor, card.id, { dueAt: `${issue.dueAt}T17:00:00` })
    remember(ctx, card.id, issue, actor.member.id)
    created++
  }
  publish(ctx, actor, boardId)
  return { boardId, created, updated }
}

export function webhookSecretOk(given: string | undefined, expected: string): boolean {
  if (!given) return false
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}
