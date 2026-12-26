import type { Ctx } from '../context'
import type { ImportPreview, ImportResult, Visibility } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { newId } from '../util/ids'
import { badRequest } from '../util/errors'
import { logActivity } from './activity'
import { createMember, findMemberByUsername, getMember, listMembers } from './members'
import { accessFor } from './permissions'
import type { Actor, BoardRow, MemberRow } from './rows'

const LABEL_MAP: Record<string, string> = {
  green: 'green',
  yellow: 'yellow',
  orange: 'orange',
  red: 'red',
  purple: 'purple',
  blue: 'blue',
  sky: 'sky',
  lime: 'lime',
  pink: 'pink',
  black: 'gray',
  gray: 'gray',
}

export interface ParsedExport {
  sourceId: string | null
  name: string
  desc: string
  shortLink: string | null
  url: string | null
  closed: boolean
  suggestedVisibility: Visibility
  lists: ParsedList[]
  cards: ParsedCard[]
  labels: ParsedLabel[]
  checklists: ParsedChecklist[]
  comments: ParsedComment[]
  members: ParsedMember[]
  actions: Raw[]
  warnings: string[]
}

interface ParsedList {
  sourceId: string
  name: string
  pos: number
  closed: boolean
}
interface ParsedCard {
  sourceId: string
  name: string
  desc: string
  idList: string
  pos: number
  closed: boolean
  due: string | null
  dueComplete: boolean
  start: string | null
  idShort: number | null
  shortLink: string | null
  idMembers: string[]
  idLabels: string[]
  attachments: ParsedAttachment[]
  createdAt: string | null
  updatedAt: string | null
}
interface ParsedLabel {
  sourceId: string
  name: string
  color: string
}
interface ParsedChecklist {
  sourceId: string
  cardId: string
  name: string
  pos: number
  items: Array<{ sourceId: string; name: string; pos: number; checked: boolean }>
}
interface ParsedComment {
  sourceId: string
  cardId: string
  memberId: string | null
  authorName: string | null
  text: string
  date: string | null
}
interface ParsedAttachment {
  sourceId: string
  name: string
  url: string
  mime: string | null
  bytes: number | null
  date: string | null
  isUpload: boolean
}
interface ParsedMember {
  sourceId: string
  username: string
  fullName: string
  isBoardAdmin: boolean
}
type Raw = Record<string, unknown>

function isObj(v: unknown): v is Raw {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}
function flag(v: unknown): boolean {
  return v === true || v === 1 || v === 'true'
}
function time(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}
function clip(v: string, max: number): string {
  return v.replace(/\s+/g, ' ').trim().slice(0, max)
}

export function parseBoardExport(value: unknown): ParsedExport {
  if (!isObj(value)) throw badRequest('This file is not a board export. Choose the JSON export of a single board.')
  if (!Array.isArray(value.lists) || !Array.isArray(value.cards)) {
    throw badRequest('This file is not a board export. It needs lists and cards.')
  }
  const warnings: string[] = []
  const customFields = arr(value.customFields).length
  if (customFields) warnings.push(`${customFields} custom fields were left behind. This version does not use custom fields.`)
  const permission = str(isObj(value.prefs) ? value.prefs.permissionLevel : '')
  let suggestedVisibility: Visibility = 'workspace'
  if (permission === 'private') suggestedVisibility = 'private'
  if (permission === 'public') warnings.push('The export was world-visible. This copy stays inside the workspace.')

  const membersById = new Map<string, ParsedMember>()
  const adminIds = new Set<string>()
  for (const m of arr(value.memberships)) {
    if (!isObj(m)) continue
    const id = str(m.idMember)
    if (id && (m.memberType === 'admin' || m.memberType === 'owner')) adminIds.add(id)
  }
  const takeMember = (m: Raw, admin = false) => {
    const sourceId = str(m.id)
    if (!sourceId) return
    const fullName = clip(str(m.fullName) || str(m.username) || 'Imported member', 80)
    const username = normalizeUsername(str(m.username) || fullName) || `member${membersById.size + 1}`
    const prev = membersById.get(sourceId)
    membersById.set(sourceId, {
      sourceId,
      username: prev?.username || username,
      fullName: prev?.fullName || fullName,
      isBoardAdmin: admin || prev?.isBoardAdmin || adminIds.has(sourceId) || m.memberType === 'admin',
    })
  }
  for (const m of arr(value.members)) if (isObj(m)) takeMember(m)

  const labels: ParsedLabel[] = []
  const seenLabels = new Set<string>()
  const takeLabel = (l: Raw) => {
    const sourceId = str(l.id)
    if (!sourceId || seenLabels.has(sourceId)) return
    seenLabels.add(sourceId)
    const color = LABEL_MAP[str(l.color).toLowerCase()] ?? 'gray'
    labels.push({ sourceId, name: clip(str(l.name), 60), color: LABEL_COLOR_KEYS.includes(color) ? color : 'gray' })
  }
  for (const l of arr(value.labels)) if (isObj(l)) takeLabel(l)

  const lists: ParsedList[] = []
  arr(value.lists).forEach((l, i) => {
    if (!isObj(l) || !str(l.id)) return
    lists.push({ sourceId: str(l.id), name: clip(str(l.name) || 'List', 120), pos: num(l.pos, (i + 1) * 1024), closed: flag(l.closed) })
  })
  lists.sort((a, b) => a.pos - b.pos)

  const createdAt = new Map<string, string>()
  const actions = arr(value.actions).filter(isObj)
  for (const action of actions) {
    if (str(action.type) !== 'createCard' && str(action.type) !== 'copyCard') continue
    const data = isObj(action.data) ? action.data : {}
    const card = isObj(data.card) ? data.card : {}
    const id = str(card.id)
    const date = time(action.date)
    if (id && date && !createdAt.has(id)) createdAt.set(id, date)
    if (isObj(action.memberCreator)) takeMember(action.memberCreator)
  }

  const cards: ParsedCard[] = []
  let skipped = 0
  for (const [i, c] of arr(value.cards).entries()) {
    if (!isObj(c) || !str(c.id) || !str(c.idList)) {
      skipped++
      continue
    }
    if (!lists.some((l) => l.sourceId === str(c.idList))) {
      skipped++
      continue
    }
    const attachments: ParsedAttachment[] = []
    for (const a of arr(c.attachments)) {
      if (!isObj(a) || !str(a.url)) continue
      attachments.push({
        sourceId: str(a.id) || newId('at'),
        name: clip(str(a.name) || 'Attachment', 180),
        url: str(a.url).slice(0, 2000),
        mime: str(a.mimeType).slice(0, 120) || null,
        bytes: typeof a.bytes === 'number' ? a.bytes : null,
        date: time(a.date),
        isUpload: a.isUpload === true,
      })
    }
    for (const l of arr(c.labels)) if (isObj(l)) takeLabel(l)
    for (const id of arr(c.idMembers)) if (typeof id === 'string') ensureMemberStub(membersById, id)
    const idShort = typeof c.idShort === 'number' && c.idShort > 0 ? Math.floor(c.idShort) : null
    cards.push({
      sourceId: str(c.id),
      name: clip(str(c.name) || 'Untitled', 500),
      desc: str(c.desc).slice(0, 50000),
      idList: str(c.idList),
      pos: num(c.pos, (i + 1) * 1024),
      closed: flag(c.closed),
      due: time(c.due),
      dueComplete: flag(c.dueComplete),
      start: time(c.start),
      idShort,
      shortLink: str(c.shortLink) || null,
      idMembers: arr(c.idMembers).filter((x): x is string => typeof x === 'string'),
      idLabels: arr(c.idLabels).filter((x): x is string => typeof x === 'string'),
      attachments,
      createdAt: createdAt.get(str(c.id)) ?? time(c.dateLastActivity) ?? null,
      updatedAt: time(c.dateLastActivity) ?? createdAt.get(str(c.id)) ?? null,
    })
  }
  if (skipped) warnings.push(`${skipped} cards were skipped because their list was missing.`)

  const checklists: ParsedChecklist[] = []
  const takeChecklist = (cl: Raw) => {
    const cardId = str(cl.idCard)
    const sourceId = str(cl.id)
    if (!cardId || !sourceId) return
    checklists.push({
      sourceId,
      cardId,
      name: clip(str(cl.name) || 'Checklist', 200),
      pos: num(cl.pos, (checklists.length + 1) * 1024),
      items: arr(cl.checkItems).flatMap((item, n) => {
        if (!isObj(item)) return []
        return [
          {
            sourceId: str(item.id) || `${sourceId}:${n}`,
            name: clip(str(item.name) || 'Item', 1000),
            pos: num(item.pos, (n + 1) * 1024),
            checked: str(item.state) === 'complete' || flag(item.checked),
          },
        ]
      }),
    })
  }
  for (const cl of arr(value.checklists)) if (isObj(cl)) takeChecklist(cl)
  if (checklists.length === 0) {
    for (const c of arr(value.cards)) {
      if (!isObj(c)) continue
      for (const cl of arr(c.checklists)) if (isObj(cl)) takeChecklist({ ...cl, idCard: cl.idCard ?? c.id })
    }
  }

  const comments: ParsedComment[] = []
  for (const action of actions) {
    if (str(action.type) !== 'commentCard') continue
    const data = isObj(action.data) ? action.data : {}
    const card = isObj(data.card) ? data.card : {}
    const text = str(data.text).slice(0, 20000)
    if (!str(card.id) || !text) continue
    const creator = isObj(action.memberCreator) ? action.memberCreator : {}
    if (isObj(action.memberCreator)) takeMember(action.memberCreator)
    comments.push({
      sourceId: str(action.id) || newId('cm'),
      cardId: str(card.id),
      memberId: str(creator.id) || null,
      authorName: clip(str(creator.fullName) || str(creator.username), 80) || null,
      text,
      date: time(action.date),
    })
  }
  if (comments.length > 10000) {
    comments.length = 10000
    warnings.push('Only the first 10,000 comments were imported.')
  }
  const uploads = cards.reduce((n, c) => n + c.attachments.filter((a) => a.isUpload).length, 0)
  if (uploads) warnings.push(`${uploads} uploaded files are kept as links. The export does not include the file bytes, so covers cannot be rebuilt from them.`)

  return {
    sourceId: str(value.id) || null,
    name: clip(str(value.name) || 'Imported board', 200),
    desc: str(value.desc).slice(0, 5000),
    shortLink: str(value.shortLink) || null,
    url: str(value.url) || null,
    closed: flag(value.closed),
    suggestedVisibility,
    lists,
    cards,
    labels,
    checklists,
    comments,
    members: [...membersById.values()],
    actions,
    warnings,
  }
}

function ensureMemberStub(map: Map<string, ParsedMember>, id: string) {
  if (!id || map.has(id)) return
  const suffix = id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-8) || String(map.size + 1)
  map.set(id, { sourceId: id, username: `imported${suffix}`, fullName: 'Imported member', isBoardAdmin: false })
}

export function previewBoardExport(ctx: Ctx, actor: Actor, parsed: ParsedExport): ImportPreview {
  const existing = listMembers(ctx, { includeDeactivated: true })
  const previous = parsed.sourceId
    ? ctx.db.get<{ id: string; title: string }>('SELECT id, title FROM boards WHERE workspace_id = ? AND source_id = ? ORDER BY created_at DESC LIMIT 1', [
        ctx.workspaceId,
        parsed.sourceId,
      ])
    : undefined
  let previouslyImported: ImportPreview['previouslyImported'] = null
  if (previous) {
    const board = ctx.db.get<BoardRow>('SELECT * FROM boards WHERE id = ?', [previous.id])
    if (board && accessFor(ctx, actor.member, board).canView) previouslyImported = { boardId: previous.id, title: previous.title }
    else previouslyImported = { boardId: '', title: 'a board you cannot open' }
  }
  return {
    boardName: parsed.name,
    sourceId: parsed.sourceId,
    lists: parsed.lists.length,
    archivedLists: parsed.lists.filter((l) => l.closed).length,
    cards: parsed.cards.length,
    archivedCards: parsed.cards.filter((c) => c.closed).length,
    checklists: parsed.checklists.length,
    checkItems: parsed.checklists.reduce((n, cl) => n + cl.items.length, 0),
    comments: parsed.comments.length,
    attachments: parsed.cards.reduce((n, c) => n + c.attachments.length, 0),
    labels: parsed.labels.length,
    usedLabels: new Set(parsed.cards.flatMap((c) => c.idLabels)).size,
    members: parsed.members.map((m) => ({
      sourceId: m.sourceId,
      username: m.username,
      fullName: m.fullName,
      suggestedMemberId: suggestMember(existing, m)?.id ?? null,
      isBoardAdmin: m.isBoardAdmin,
    })),
    previouslyImported,
    suggestedVisibility: parsed.suggestedVisibility,
    warnings: parsed.warnings,
  }
}

function suggestMember(existing: MemberRow[], m: ParsedMember): MemberRow | undefined {
  return (
    existing.find((e) => e.source_id === m.sourceId) ??
    existing.find((e) => e.username === m.username) ??
    existing.find((e) => e.display_name.toLowerCase() === m.fullName.toLowerCase())
  )
}

export interface ImportOptions {
  title?: string
  visibility?: Visibility
  members?: Record<string, string>
}

export function importBoardExport(ctx: Ctx, actor: Actor, parsed: ParsedExport, options: ImportOptions = {}): ImportResult {
  const title = clip(options.title || parsed.name, 200) || 'Imported board'
  const visibility: Visibility = options.visibility === 'private' || options.visibility === 'workspace' ? options.visibility : parsed.suggestedVisibility
  const choices = options.members ?? {}
  const warnings = [...parsed.warnings]
  const counts = { lists: 0, cards: 0, checklists: 0, checkItems: 0, comments: 0, attachments: 0, labels: 0, membersCreated: 0, activity: 0 }
  const boardId = ctx.db.tx(() => {
    const now = ctx.now().toISOString()
    const id = newId('bd')
    ctx.db.run(
      `INSERT INTO boards (id, workspace_id, title, description, visibility, color, miro_url, is_template, next_card_number,
         source_id, source_short_link, source_url, created_by, created_at, updated_at, activity_at, archived_at)
       VALUES (?, ?, ?, ?, ?, 'teal', NULL, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        ctx.workspaceId,
        title,
        parsed.desc,
        visibility,
        parsed.sourceId,
        parsed.shortLink,
        parsed.url,
        actor.member.id,
        now,
        now,
        now,
        parsed.closed ? now : null,
      ],
    )
    ctx.db.run('INSERT INTO board_members (board_id, member_id, role, added_at) VALUES (?, ?, ?, ?)', [id, actor.member.id, 'admin', now])

    const memberMap = new Map<string, string | null>()
    for (const m of parsed.members) {
      const resolved = resolveImportMember(ctx, m, choices[m.sourceId], counts)
      memberMap.set(m.sourceId, resolved)
      if (resolved) {
        const role = m.isBoardAdmin ? 'admin' : 'member'
        ctx.db.run('INSERT OR IGNORE INTO board_members (board_id, member_id, role, added_at) VALUES (?, ?, ?, ?)', [id, resolved, role, now])
      }
    }

    const listMap = new Map<string, string>()
    for (const l of parsed.lists) {
      const listId = newId('ls')
      listMap.set(l.sourceId, listId)
      ctx.db.run(
        'INSERT INTO lists (id, board_id, title, position, source_id, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [listId, id, l.name, l.pos, l.sourceId, now, now, l.closed ? now : null],
      )
      counts.lists++
    }
    const labelMap = new Map<string, string>()
    for (const l of parsed.labels) {
      const labelId = newId('lb')
      labelMap.set(l.sourceId, labelId)
      ctx.db.run('INSERT INTO labels (id, board_id, name, color, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
        labelId,
        id,
        l.name,
        l.color,
        l.sourceId,
        now,
      ])
      counts.labels++
    }
    const cardMap = new Map<string, string>()
    const usedNumbers = new Set<number>()
    let nextNumber = 1
    const takeNumber = (preferred: number | null) => {
      if (preferred && !usedNumbers.has(preferred)) {
        usedNumbers.add(preferred)
        nextNumber = Math.max(nextNumber, preferred + 1)
        return preferred
      }
      while (usedNumbers.has(nextNumber)) nextNumber++
      usedNumbers.add(nextNumber)
      return nextNumber++
    }
    for (const c of parsed.cards) {
      const listId = listMap.get(c.idList)
      if (!listId) continue
      const cardId = newId('cd')
      cardMap.set(c.sourceId, cardId)
      const created = c.createdAt ?? now
      const updated = c.updatedAt ?? created
      ctx.db.run(
        `INSERT INTO cards (id, board_id, list_id, number, title, description, position, due_at, due_complete, start_at,
           cover_attachment_id, cover_cleared, miro_url, source_id, source_short_link, created_by, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?, ?, ?, ?, ?)`,
        [
          cardId,
          id,
          listId,
          takeNumber(c.idShort),
          c.name,
          c.desc,
          c.pos,
          c.due,
          c.dueComplete ? 1 : 0,
          c.start,
          c.sourceId,
          c.shortLink,
          actor.member.id,
          created,
          updated,
          c.closed ? updated : null,
        ],
      )
      counts.cards++
      for (const mid of c.idMembers) {
        const mapped = memberMap.get(mid)
        if (mapped) ctx.db.run('INSERT OR IGNORE INTO card_members (card_id, member_id, added_at) VALUES (?, ?, ?)', [cardId, mapped, created])
      }
      for (const lid of c.idLabels) {
        const mapped = labelMap.get(lid)
        if (mapped) ctx.db.run('INSERT OR IGNORE INTO card_labels (card_id, label_id) VALUES (?, ?)', [cardId, mapped])
      }
      for (const a of c.attachments) {
        const kind = a.isUpload ? 'file' : 'link'
        ctx.db.run(
          `INSERT INTO attachments (id, card_id, kind, name, url, storage_key, mime_type, size, external, source_id, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?)`,
          [newId('at'), cardId, kind, a.name, a.url, a.mime, a.bytes, a.isUpload ? 1 : 0, a.sourceId, a.date ?? created],
        )
        counts.attachments++
      }
    }
    ctx.db.run('UPDATE boards SET next_card_number = ? WHERE id = ?', [nextNumber, id])
    for (const cl of parsed.checklists) {
      const cardId = cardMap.get(cl.cardId)
      if (!cardId) continue
      const checklistId = newId('cl')
      ctx.db.run('INSERT INTO checklists (id, card_id, title, position, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
        checklistId,
        cardId,
        cl.name,
        cl.pos,
        cl.sourceId,
        now,
      ])
      counts.checklists++
      for (const item of cl.items) {
        ctx.db.run(
          `INSERT INTO check_items (id, checklist_id, text, checked, position, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [newId('ci'), checklistId, item.name, item.checked ? 1 : 0, item.pos, item.sourceId, now],
        )
        counts.checkItems++
      }
    }
    for (const comment of parsed.comments) {
      const cardId = cardMap.get(comment.cardId)
      if (!cardId) continue
      const memberId = comment.memberId ? memberMap.get(comment.memberId) ?? null : null
      ctx.db.run(
        `INSERT INTO comments (id, card_id, member_id, author_name, body, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [newId('cm'), cardId, memberId, comment.authorName, comment.text, comment.sourceId, comment.date ?? now],
      )
      counts.comments++
    }
    const history = parsed.actions
      .filter((a) => str(a.type) !== 'commentCard')
      .sort((a, b) => str(a.date).localeCompare(str(b.date)))
    const kept = history.slice(-400)
    if (history.length > kept.length) warnings.push(`Older history was shortened to the latest ${kept.length} events.`)
    for (const action of kept) {
      if (importAction(ctx, id, action, cardMap, memberMap)) counts.activity++
    }
    logActivity(ctx, {
      boardId: id,
      memberId: actor.member.id,
      type: 'board_imported',
      data: { title, cards: counts.cards, lists: counts.lists },
    })
    counts.activity++
    return id
  })
  ctx.bus.publish({ type: 'boards', boardId, clientId: actor.clientId })
  ctx.bus.publish({ type: 'members' })
  return { boardId, title, counts, warnings }
}

function resolveImportMember(ctx: Ctx, m: ParsedMember, choice: string | undefined, counts: ImportResult['counts']): string | null {
  if (choice === 'skip') return null
  if (choice && choice !== 'create') {
    const member = getMember(ctx, choice)
    if (!member || member.deactivated_at) throw badRequest(`The chosen profile for ${m.fullName} is not available`)
    if (!member.source_id) ctx.db.run('UPDATE members SET source_id = ? WHERE id = ? AND source_id IS NULL', [m.sourceId, member.id])
    return member.id
  }
  const bySource = ctx.db.get<MemberRow>('SELECT * FROM members WHERE workspace_id = ? AND source_id = ?', [ctx.workspaceId, m.sourceId])
  if (bySource) return bySource.id
  const byName = findMemberByUsername(ctx, m.username)
  if (byName) {
    if (!byName.source_id) ctx.db.run('UPDATE members SET source_id = ? WHERE id = ? AND source_id IS NULL', [m.sourceId, byName.id])
    return byName.id
  }
  const created = createMember(ctx, { displayName: m.fullName, username: m.username, sourceId: m.sourceId, role: 'member' })
  counts.membersCreated++
  return created.id
}

function importAction(ctx: Ctx, boardId: string, action: Raw, cardMap: Map<string, string>, memberMap: Map<string, string | null>): boolean {
  const type = str(action.type)
  const data = isObj(action.data) ? action.data : {}
  const card = isObj(data.card) ? data.card : {}
  const cardId = cardMap.get(str(card.id))
  if (!cardId && type !== 'createList') return false
  const creator = isObj(action.memberCreator) ? action.memberCreator : {}
  const memberId = str(creator.id) ? memberMap.get(str(creator.id)) ?? null : null
  const actorName = str(creator.fullName) || null
  const at = time(action.date) ?? undefined
  const listAfter = isObj(data.listAfter) ? data.listAfter : null
  const listBefore = isObj(data.listBefore) ? data.listBefore : null
  let mapped: { type: string; data: Raw } | null = null
  if ((type === 'createCard' || type === 'copyCard') && cardId) {
    mapped = { type: 'card_created', data: { card: { id: cardId, title: str(card.name) }, imported: true } }
  } else if (type === 'updateCard' && cardId && listAfter && listBefore) {
    mapped = {
      type: 'card_moved',
      data: { card: { id: cardId, title: str(card.name) }, fromList: { title: str(listBefore.name) }, toList: { title: str(listAfter.name) }, imported: true },
    }
  } else if (type === 'updateCard' && cardId && isObj(data.old) && str(data.old.name)) {
    mapped = { type: 'card_renamed', data: { from: str(data.old.name), to: str(card.name), imported: true } }
  } else if ((type === 'addMemberToCard' || type === 'removeMemberFromCard') && cardId) {
    const who = isObj(data.member) ? data.member : isObj(data.idMember) ? {} : {}
    mapped = {
      type: type === 'addMemberToCard' ? 'card_member_added' : 'card_member_removed',
      data: { member: { name: str(who.fullName) || str(who.username) || 'Someone' }, imported: true },
    }
  } else if (type === 'updateCheckItemStateOnCard' && cardId) {
    const item = isObj(data.checkItem) ? data.checkItem : {}
    mapped = {
      type: str(item.state) === 'complete' ? 'checkitem_checked' : 'checkitem_unchecked',
      data: { text: str(item.name), imported: true },
    }
  } else if (type === 'addChecklistToCard' && cardId) {
    const cl = isObj(data.checklist) ? data.checklist : {}
    mapped = { type: 'checklist_added', data: { checklist: { title: str(cl.name) || 'Checklist' }, imported: true } }
  } else if (type === 'addAttachmentToCard' && cardId) {
    const att = isObj(data.attachment) ? data.attachment : {}
    mapped = { type: 'attachment_added', data: { name: str(att.name) || 'Attachment', imported: true } }
  }
  if (!mapped) return false
  logActivity(ctx, { boardId, cardId: cardId ?? null, memberId, actorName, type: mapped.type, data: mapped.data, at })
  return true
}
