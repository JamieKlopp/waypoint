import { formatImportedBoardTitle } from './title'
import type { CustomFieldValue, ImportMode } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { badRequest } from '../util/errors'
import { inferCustomFieldType, parseCsv, parseFlexibleDate } from './csv'
import type {
  ImportAdapter,
  ImportBundleCard,
  ImportBundleCardLink,
  ImportBundleComment,
  ImportBundleCustomFieldDef,
  ImportBundleDependency,
  ImportBundleLabel,
  ImportBundleList,
  ImportBundleMember,
  WaypointImportBundle,
} from './types'

const RESERVED_JIRA_HEADERS = new Set([
  'summary',
  'description',
  'status',
  'assignee',
  'assignee id',
  'created',
  'updated',
  'due date',
  'start date',
  'custom field (start date)',
  'labels',
  'comment',
  'comments',
  'parent',
  'parent key',
  'parent id',
  'epic link',
  'custom field (epic link)',
  'project name',
  'project key',
  'issue id',
  'blocked by',
  'blocks',
  'relates to',
])

const PRIORITY_COLORS: Record<string, string> = {
  highest: 'red',
  blocker: 'red',
  critical: 'red',
  high: 'orange',
  medium: 'yellow',
  low: 'blue',
  lowest: 'gray',
}

const ISSUE_TYPE_COLORS: Record<string, string> = {
  bug: 'red',
  epic: 'purple',
  story: 'green',
  task: 'blue',
  'sub-task': 'cyan',
  subtask: 'cyan',
  improvement: 'teal',
}

const DONE_STATUSES = new Set(['done', 'closed', 'resolved', 'complete', 'completed'])

function isLinkHeader(lower: string): boolean {
  return /^outward issue link \(.+\)$/i.test(lower) || /^inward issue link \(.+\)$/i.test(lower)
}

function cleanCustomFieldName(header: string): string {
  const m = header.match(/^custom field \((.+)\)$/i)
  return (m ? m[1] : header).trim().slice(0, 120)
}

function coerceCustomValue(fieldType: ImportBundleCustomFieldDef['fieldType'], raw: string): CustomFieldValue {
  const v = raw.trim()
  if (!v) return null
  if (fieldType === 'number') {
    const n = Number(v.replace(/[$,%\s]/g, '').replace(/,/g, ''))
    return Number.isFinite(n) ? n : v
  }
  if (fieldType === 'checkbox') {
    return ['true', 'yes', '1', 'x', 'checked'].includes(v.toLowerCase())
  }
  return v
}

function parseJiraComment(raw: string): { date: string | null; author: string | null; text: string } {
  const trimmed = raw.trim()
  const firstSemi = trimmed.indexOf(';')
  if (firstSemi > 0) {
    const secondSemi = trimmed.indexOf(';', firstSemi + 1)
    if (secondSemi > firstSemi) {
      const datePart = trimmed.slice(0, firstSemi).trim()
      const authorPart = trimmed.slice(firstSemi + 1, secondSemi).trim()
      const bodyPart = trimmed.slice(secondSemi + 1).trim()
      const parsedDate = parseFlexibleDate(datePart)
      if (parsedDate && bodyPart) {
        return { date: parsedDate, author: authorPart || null, text: bodyPart }
      }
    }
  }
  return { date: null, author: null, text: trimmed }
}

function splitRefs(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export const jiraAdapter: ImportAdapter = {
  id: 'jira',
  label: 'Jira CSV',
  modes: ['file'],

  detect({ filename, content }) {
    if (typeof content !== 'string') return false
    const matrix = parseCsv(content.slice(0, 4096))
    const headers = (matrix[0] ?? []).map((h) => h.trim().toLowerCase())
    if (headers.includes('issue key') && headers.includes('summary')) return true
    if (headers.includes('issue type') && headers.includes('summary') && headers.includes('status')) return true
    if (filename && filename.toLowerCase().includes('jira') && filename.toLowerCase().endsWith('.csv')) return true
    return false
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    if (typeof input !== 'string' || !input.trim()) {
      throw badRequest('Jira import expects a non-empty CSV file')
    }
    const matrix = parseCsv(input)
    if (matrix.length < 2) {
      throw badRequest('Jira CSV has no issue rows to import')
    }

    const rawHeaders = matrix[0].map((h) => h.trim())
    const dataRows = matrix.slice(1).filter((r) => r.some((c) => c.trim() !== ''))
    if (dataRows.length === 0) {
      throw badRequest('Jira CSV has no issue rows to import')
    }

    // Preserve ALL indices for repeated Jira headers (Labels, Comment, Outward issue link (Blocks), etc.)
    const headerIndices = new Map<string, number[]>()
    const canonicalHeader = new Map<string, string>()
    rawHeaders.forEach((h, idx) => {
      if (!h) return
      const lower = h.toLowerCase()
      const list = headerIndices.get(lower)
      if (list) list.push(idx)
      else {
        headerIndices.set(lower, [idx])
        canonicalHeader.set(lower, h)
      }
    })

    const getAll = (row: string[], candidates: string[]): string[] => {
      const out: string[] = []
      for (const c of candidates) {
        const indices = headerIndices.get(c)
        if (!indices) continue
        for (const idx of indices) {
          const val = (row[idx] ?? '').trim()
          if (val) out.push(val)
        }
      }
      return out
    }

    const getFirst = (row: string[], candidates: string[]): string => getAll(row, candidates)[0] ?? ''

    const warnings: string[] = []
    const unmappedFields: string[] = []

    const boardNameFromFile = context?.filename ? formatImportedBoardTitle(context.filename, '') : ''
    const firstProject =
      dataRows.map((r) => getFirst(r, ['project name', 'project key'])).find(Boolean) || ''
    const boardName = (firstProject || boardNameFromFile || 'Jira Import').slice(0, 200)

    const listMap = new Map<string, ImportBundleList>()
    const ensureList = (statusName: string): ImportBundleList => {
      const clean = (statusName || 'To Do').trim().slice(0, 120)
      const key = clean.toLowerCase()
      let list = listMap.get(key)
      if (!list) {
        list = {
          sourceId: 'jira_st_' + (listMap.size + 1),
          name: clean,
          pos: (listMap.size + 1) * 1024,
          closed: false,
        }
        listMap.set(key, list)
      }
      return list
    }

    const memberMap = new Map<string, ImportBundleMember>()
    const ensureMember = (raw: string): string | null => {
      const clean = raw.trim()
      if (!clean || clean.toLowerCase() === 'unassigned') return null
      const key = clean.toLowerCase()
      let m = memberMap.get(key)
      if (!m) {
        const isEmail = clean.includes('@')
        const base = isEmail ? clean.split('@')[0] : clean
        m = {
          sourceId: 'jira_m_' + (memberMap.size + 1),
          username: normalizeUsername(base) || 'member' + (memberMap.size + 1),
          fullName: clean.slice(0, 80),
          email: isEmail ? clean.toLowerCase() : null,
          isBoardAdmin: false,
        }
        memberMap.set(key, m)
      }
      return m.sourceId
    }

    const labelMap = new Map<string, ImportBundleLabel>()
    const ensureLabel = (name: string, forcedColor?: string): string => {
      const clean = name.trim().slice(0, 60)
      const key = clean.toLowerCase()
      let lbl = labelMap.get(key)
      if (!lbl) {
        const color = forcedColor ?? LABEL_COLOR_KEYS[labelMap.size % LABEL_COLOR_KEYS.length] ?? 'blue'
        lbl = { sourceId: 'jira_lb_' + (labelMap.size + 1), name: clean, color }
        labelMap.set(key, lbl)
      }
      return lbl.sourceId
    }

    // Extra columns -> custom fields (including Priority, Issue Type, Issue key, Reporter, Custom field (...), etc.)
    const customLowerHeaders: string[] = []
    for (const lower of headerIndices.keys()) {
      if (RESERVED_JIRA_HEADERS.has(lower)) continue
      if (isLinkHeader(lower)) continue
      customLowerHeaders.push(lower)
    }

    const customFields: ImportBundleCustomFieldDef[] = customLowerHeaders.map((lower, idx) => {
      const vals = dataRows.map((r) => getAll(r, [lower]).join(', '))
      const forceSelect = lower === 'priority' || lower === 'issue type'
      const inferred = forceSelect
        ? { fieldType: 'select' as const, options: [...new Set(vals.map((v) => v.trim()).filter(Boolean))] }
        : inferCustomFieldType(vals)
      return {
        sourceId: 'jira_cf_' + (idx + 1),
        name: cleanCustomFieldName(canonicalHeader.get(lower) ?? lower),
        fieldType: inferred.fieldType,
        options: inferred.options,
        position: (idx + 1) * 1024,
      }
    })
    const cfByLower = new Map(customLowerHeaders.map((h, i) => [h, customFields[i]]))

    // Identify all Jira issue-link columns
    const linkColumns: Array<{ lower: string; direction: 'outward' | 'inward'; linkType: string }> = []
    for (const lower of headerIndices.keys()) {
      const outMatch = lower.match(/^outward issue link \((.+)\)$/i)
      if (outMatch) {
        linkColumns.push({ lower, direction: 'outward', linkType: outMatch[1].trim().toLowerCase() })
        continue
      }
      const inMatch = lower.match(/^inward issue link \((.+)\)$/i)
      if (inMatch) {
        linkColumns.push({ lower, direction: 'inward', linkType: inMatch[1].trim().toLowerCase() })
      }
    }

    const cards: ImportBundleCard[] = []
    const comments: ImportBundleComment[] = []
    const cardByRef = new Map<string, string>()
    const pendingParents: Array<{ card: ImportBundleCard; parentRef: string }> = []
    const pendingBlocks: Array<{ predRef: string; succRef: string; currentIsPred: boolean; currentId: string }> = []
    const pendingRelates: Array<{ fromId: string; targetRef: string }> = []

    dataRows.forEach((row, idx) => {
      const issueKey = getFirst(row, ['issue key'])
      const issueId = getFirst(row, ['issue id'])
      const summary = getFirst(row, ['summary'])
      const name = (summary || issueKey || 'Untitled issue').slice(0, 500)
      const cardId = issueKey || issueId || 'jira_row_' + (idx + 1)
      const status = getFirst(row, ['status']) || 'To Do'
      const list = ensureList(status)

      const memberSourceIds: string[] = []
      const assigneeRaw = getFirst(row, ['assignee'])
      const assigneeId = ensureMember(assigneeRaw)
      if (assigneeId) memberSourceIds.push(assigneeId)

      const labelIds: string[] = []
      // Repeated Labels columns
      for (const cell of getAll(row, ['labels'])) {
        for (const tag of cell.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)) {
          const lid = ensureLabel(tag)
          if (!labelIds.includes(lid)) labelIds.push(lid)
        }
      }
      // Priority label
      const priority = getFirst(row, ['priority'])
      if (priority) {
        const lid = ensureLabel(priority, PRIORITY_COLORS[priority.toLowerCase()])
        if (!labelIds.includes(lid)) labelIds.push(lid)
      }
      // Issue Type label
      const issueType = getFirst(row, ['issue type'])
      if (issueType) {
        const lid = ensureLabel(issueType, ISSUE_TYPE_COLORS[issueType.toLowerCase()])
        if (!labelIds.includes(lid)) labelIds.push(lid)
      }

      const customValues: Record<string, CustomFieldValue> = {}
      for (const lower of customLowerHeaders) {
        const joined = getAll(row, [lower]).join(', ')
        if (!joined) continue
        const cf = cfByLower.get(lower)!
        customValues[cf.sourceId] = coerceCustomValue(cf.fieldType, joined)
      }

      const card: ImportBundleCard = {
        sourceId: cardId,
        name,
        desc: getFirst(row, ['description']).slice(0, 40000),
        listSourceId: list.sourceId,
        parentCardSourceId: null,
        pos: (idx + 1) * 1024,
        closed: false,
        start: parseFlexibleDate(getFirst(row, ['start date', 'custom field (start date)'])),
        due: parseFlexibleDate(getFirst(row, ['due date'])),
        dueComplete: DONE_STATUSES.has(status.trim().toLowerCase()),
        idShort: null,
        shortLink: issueKey ? issueKey.slice(0, 40) : null,
        memberSourceIds,
        labelSourceIds: labelIds,
        attachments: [],
        customValues,
        createdAt: parseFlexibleDate(getFirst(row, ['created'])),
        updatedAt: parseFlexibleDate(getFirst(row, ['updated'])),
      }
      cards.push(card)

      if (issueKey) cardByRef.set(issueKey.toLowerCase(), cardId)
      if (issueId) cardByRef.set(issueId.toLowerCase(), cardId)
      if (summary && !cardByRef.has(summary.toLowerCase())) cardByRef.set(summary.toLowerCase(), cardId)

      const parentRef = getFirst(row, ['parent', 'parent key', 'parent id', 'epic link', 'custom field (epic link)'])
      if (parentRef) pendingParents.push({ card, parentRef })

      // Repeated Comment columns
      const commentCells = getAll(row, ['comment', 'comments'])
      commentCells.forEach((rawComment, cIdx) => {
        const parsed = parseJiraComment(rawComment)
        if (!parsed.text) return
        const authorMemberId = parsed.author ? ensureMember(parsed.author) : null
        comments.push({
          sourceId: cardId + '_cm_' + (cIdx + 1),
          cardSourceId: cardId,
          memberSourceId: authorMemberId,
          authorName: parsed.author,
          text: parsed.text.slice(0, 20000),
          date: parsed.date,
        })
      })

      // Issue links (Blocks -> FS dependency, Relates/other -> card_links)
      for (const lc of linkColumns) {
        const refs = getAll(row, [lc.lower]).flatMap(splitRefs)
        for (const ref of refs) {
          if (lc.linkType.includes('block')) {
            if (lc.direction === 'outward') {
              pendingBlocks.push({ predRef: cardId, succRef: ref, currentIsPred: true, currentId: cardId })
            } else {
              pendingBlocks.push({ predRef: ref, succRef: cardId, currentIsPred: false, currentId: cardId })
            }
          } else {
            pendingRelates.push({ fromId: cardId, targetRef: ref })
          }
        }
      }
      for (const ref of getAll(row, ['blocks']).flatMap(splitRefs)) {
        pendingBlocks.push({ predRef: cardId, succRef: ref, currentIsPred: true, currentId: cardId })
      }
      for (const ref of getAll(row, ['blocked by']).flatMap(splitRefs)) {
        pendingBlocks.push({ predRef: ref, succRef: cardId, currentIsPred: false, currentId: cardId })
      }
      for (const ref of getAll(row, ['relates to']).flatMap(splitRefs)) {
        pendingRelates.push({ fromId: cardId, targetRef: ref })
      }
    })

    for (const { card, parentRef } of pendingParents) {
      const pid = cardByRef.get(parentRef.trim().toLowerCase())
      if (pid && pid !== card.sourceId) {
        card.parentCardSourceId = pid
      } else {
        warnings.push('Could not match Parent/Epic "' + parentRef + '" for "' + card.name + '".')
      }
    }

    const dependencies: ImportBundleDependency[] = []
    const seenDeps = new Set<string>()
    for (const item of pendingBlocks) {
      const predId = item.currentIsPred ? item.currentId : cardByRef.get(item.predRef.toLowerCase())
      const succId = item.currentIsPred ? cardByRef.get(item.succRef.toLowerCase()) : item.currentId
      if (!predId || !succId || predId === succId) continue
      const k = predId + '->' + succId
      if (!seenDeps.has(k)) {
        seenDeps.add(k)
        dependencies.push({ predecessorSourceId: predId, successorSourceId: succId, depType: 'FS' })
      }
    }

    const links: ImportBundleCardLink[] = []
    const seenLinks = new Set<string>()
    for (const rel of pendingRelates) {
      const toId = cardByRef.get(rel.targetRef.toLowerCase())
      if (!toId || toId === rel.fromId) continue
      const k = rel.fromId < toId ? rel.fromId + '::' + toId : toId + '::' + rel.fromId
      if (!seenLinks.has(k)) {
        seenLinks.add(k)
        links.push({ fromSourceId: rel.fromId, toSourceId: toId })
      }
    }

    return {
      sourceKind: 'jira',
      mode: context?.mode ?? 'file',
      boards: [
        {
          sourceId: null,
          name: boardName,
          desc: '',
          shortLink: null,
          url: null,
          closed: false,
          suggestedVisibility: 'workspace',
          defaultView: 'board',
          viewPreset: 'jira',
          lists: [...listMap.values()],
          cards,
          labels: [...labelMap.values()],
          customFields,
          dependencies,
          links,
          checklists: [],
          comments,
        },
      ],
      members: [...memberMap.values()],
      warnings,
      unmappedFields,
    }
  },
}
