import type { Ctx } from '../context'
import type { SearchResponse, SearchResult } from '../../shared/types'
import { dueState } from '../../shared/due'
import { escapeLike, excerpt } from '../util/text'
import { buildCardSummaries } from './dto'
import { visibleBoardsSql } from './permissions'
import type { CardRow, MemberRow } from './rows'

export interface SearchQuery {
  text?: string
  memberId?: string
  due?: 'overdue' | 'soon' | 'later' | 'complete' | 'none' | ''
  list?: string
  boardId?: string
  hasAttachment?: boolean
  labelId?: string
  archived?: 'exclude' | 'include' | 'only'
  limit?: number
}

interface Joined extends CardRow {
  board_title: string
  board_color: string
  list_title: string
  list_archived: string | null
  board_archived: string | null
}

export function searchTerms(raw: string): string[] {
  const quoted = [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean)
  const rest = raw.replace(/"[^"]*"/g, ' ')
  const words = rest
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return [...quoted, ...words].slice(0, 12)
}

export function searchCards(ctx: Ctx, member: MemberRow, query: SearchQuery): SearchResponse {
  const terms = searchTerms(query.text ?? '')
  const vis = visibleBoardsSql(ctx, member)
  const params: Record<string, string | number> = { ...vis.params }
  const where = [vis.sql, 'b.is_template = 0']
  const archived = query.archived ?? 'exclude'
  if (archived === 'exclude') {
    where.push('c.archived_at IS NULL AND l.archived_at IS NULL AND b.archived_at IS NULL')
  } else if (archived === 'only') {
    where.push('(c.archived_at IS NOT NULL OR l.archived_at IS NOT NULL OR b.archived_at IS NOT NULL)')
  }
  if (query.memberId) {
    where.push('EXISTS (SELECT 1 FROM card_members cms WHERE cms.card_id = c.id AND cms.member_id = $member)')
    params.member = query.memberId
  }
  if (query.boardId) {
    where.push('c.board_id = $board')
    params.board = query.boardId
  }
  if (query.list) {
    where.push('(c.list_id = $list OR l.title = $list COLLATE NOCASE)')
    params.list = query.list
  }
  if (query.hasAttachment) {
    where.push('EXISTS (SELECT 1 FROM attachments att WHERE att.card_id = c.id AND att.deleted_at IS NULL)')
  }
  if (query.labelId) {
    where.push(
      `EXISTS (SELECT 1 FROM card_labels clb JOIN labels lb ON lb.id = clb.label_id
        WHERE clb.card_id = c.id AND (lb.id = $label OR lb.name = $label COLLATE NOCASE))`,
    )
    params.label = query.labelId
  }
  const now = ctx.now()
  const nowIso = now.toISOString()
  const soonIso = new Date(now.getTime() + ctx.config.dueSoonHours * 3600_000).toISOString()
  if (query.due === 'overdue') {
    where.push('c.due_at IS NOT NULL AND c.due_complete = 0 AND c.due_at < $now')
    params.now = nowIso
  } else if (query.due === 'soon') {
    where.push('c.due_at IS NOT NULL AND c.due_complete = 0 AND c.due_at >= $now AND c.due_at <= $soon')
    params.now = nowIso
    params.soon = soonIso
  } else if (query.due === 'later') {
    where.push('c.due_at IS NOT NULL AND c.due_complete = 0 AND c.due_at > $soon')
    params.soon = soonIso
  } else if (query.due === 'complete') where.push('c.due_complete = 1')
  else if (query.due === 'none') where.push('c.due_at IS NULL AND c.due_complete = 0')
  terms.forEach((term, i) => {
    const key = `t${i}`
    params[key] = `%${escapeLike(term)}%`
    const like = (expr: string) => `${expr} LIKE $${key} ESCAPE '\\'`
    const parts = [
      like('c.title'),
      like('c.description'),
      `EXISTS (SELECT 1 FROM comments cm WHERE cm.card_id = c.id AND ${like('cm.body')})`,
      `EXISTS (SELECT 1 FROM checklists cl JOIN check_items ci ON ci.checklist_id = cl.id
        WHERE cl.card_id = c.id AND (${like('cl.title')} OR ${like('ci.text')}))`,
      `EXISTS (SELECT 1 FROM attachments an WHERE an.card_id = c.id AND an.deleted_at IS NULL AND ${like('an.name')})`,
    ]
    const numeric = term.replace(/^#/, '')
    if (/^\d+$/.test(numeric)) {
      params[`n${i}`] = Number(numeric)
      parts.push(`c.number = $n${i}`)
    }
    where.push(`(${parts.join(' OR ')})`)
  })
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100)
  const sqlFrom = `FROM cards c JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = c.board_id WHERE ${where.join(' AND ')}`
  const total = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${sqlFrom}`, params)!.n
  const rows = ctx.db.all<Joined>(
    `SELECT c.*, b.title AS board_title, b.color AS board_color, l.title AS list_title,
       l.archived_at AS list_archived, b.archived_at AS board_archived
     ${sqlFrom} ORDER BY c.updated_at DESC, c.number DESC LIMIT $limit`,
    { ...params, limit },
  )
  const summaries = buildCardSummaries(ctx, rows)
  const snippets = terms.length ? snippetsFor(ctx, rows, terms) : new Map<string, SearchResult['snippet']>()
  const results: SearchResult[] = rows.map((row, i) => ({
    card: summaries[i],
    boardTitle: row.board_title,
    boardColor: row.board_color,
    listTitle: row.list_title,
    listArchived: !!row.list_archived,
    boardArchived: !!row.board_archived,
    snippet: snippets.get(row.id) ?? (terms.length ? { field: 'title', text: excerpt(row.title, 160) } : null),
  }))
  return { results, total, truncated: total > results.length, query: { text: query.text ?? '', terms } }
}

function snippetsFor(ctx: Ctx, rows: Joined[], terms: string[]): Map<string, SearchResult['snippet']> {
  const out = new Map<string, SearchResult['snippet']>()
  const needle = terms[0].toLowerCase()
  const pending: string[] = []
  for (const row of rows) {
    const hit = around(row.title, needle) ?? around(row.description, needle)
    if (hit) out.set(row.id, { field: row.title.toLowerCase().includes(needle) ? 'title' : 'description', text: hit })
    else pending.push(row.id)
  }
  if (pending.length === 0) return out
  const ids = JSON.stringify(pending)
  const pattern = `%${escapeLike(terms[0])}%`
  for (const r of ctx.db.all<{ card_id: string; body: string }>(
    `SELECT card_id, body FROM comments WHERE card_id IN (SELECT value FROM json_each(?)) AND body LIKE ? ESCAPE '\\'`,
    [ids, pattern],
  )) {
    if (!out.has(r.card_id)) out.set(r.card_id, { field: 'comment', text: around(r.body, needle) ?? excerpt(r.body, 160) })
  }
  for (const r of ctx.db.all<{ card_id: string; text: string }>(
    `SELECT cl.card_id, ci.text FROM check_items ci JOIN checklists cl ON cl.id = ci.checklist_id
     WHERE cl.card_id IN (SELECT value FROM json_each(?)) AND (ci.text LIKE ? ESCAPE '\\' OR cl.title LIKE ? ESCAPE '\\')`,
    [ids, pattern, pattern],
  )) {
    if (!out.has(r.card_id)) out.set(r.card_id, { field: 'checklist', text: around(r.text, needle) ?? excerpt(r.text, 160) })
  }
  for (const r of ctx.db.all<{ card_id: string; name: string }>(
    `SELECT card_id, name FROM attachments WHERE deleted_at IS NULL AND card_id IN (SELECT value FROM json_each(?)) AND name LIKE ? ESCAPE '\\'`,
    [ids, pattern],
  )) {
    if (!out.has(r.card_id)) out.set(r.card_id, { field: 'attachment', text: r.name })
  }
  return out
}

function around(text: string, needle: string): string | null {
  const i = text.toLowerCase().indexOf(needle)
  if (i < 0) return null
  const start = Math.max(0, i - 48)
  const slice = text.slice(start, i + needle.length + 80).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '…' : '') + slice
}

export function dueFilterMatches(dueAt: string | null, complete: boolean, filter: SearchQuery['due'], now = Date.now(), soonMs = 86_400_000) {
  const state = dueState(dueAt, complete, now, soonMs)
  if (!filter) return true
  if (filter === 'later') return state === 'later'
  return state === filter
}
