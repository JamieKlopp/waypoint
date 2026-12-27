import type { CustomFieldValue, ImportMode } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { badRequest } from '../util/errors'
import { inferCustomFieldType, parseCsv, parseFlexibleDate } from './csv'
import { isZipBuffer, parseXlsx } from './xlsx'
import type {
  ImportAdapter,
  ImportBundleBoard,
  ImportBundleCard,
  ImportBundleComment,
  ImportBundleCustomFieldDef,
  ImportBundleDependency,
  ImportBundleLabel,
  ImportBundleList,
  ImportBundleMember,
  WaypointImportBundle,
} from './types'

interface ParsedItemRow {
  group: string
  record: Record<string, string>
  isSubitemSection: boolean
}

const STATUS_COLORS: Record<string, string> = {
  done: 'green',
  complete: 'green',
  completed: 'green',
  'working on it': 'orange',
  'in progress': 'orange',
  stuck: 'red',
  blocked: 'red',
  'not started': 'gray',
  todo: 'blue',
  'to do': 'blue',
  review: 'purple',
}

function statusColor(val: string, idx: number): string {
  const mapped = STATUS_COLORS[val.trim().toLowerCase()]
  if (mapped) return mapped
  return LABEL_COLOR_KEYS[idx % LABEL_COLOR_KEYS.length] ?? 'blue'
}

function findKey(headers: string[], candidates: string[]): string | null {
  for (const h of headers) {
    if (candidates.includes(h.trim().toLowerCase())) return h
  }
  return null
}

function parseTimeline(raw: string): { start: string | null; due: string | null } {
  const s = raw.trim()
  if (!s) return { start: null, due: null }
  const parts = s.split(/\s+(?:-|–|—|to)\s+/i)
  if (parts.length >= 2) {
    return { start: parseFlexibleDate(parts[0]), due: parseFlexibleDate(parts[1]) }
  }
  const single = parseFlexibleDate(s)
  return { start: single, due: single }
}

function isHeaderRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean)
  if (nonEmpty.length < 2) return false
  const first = nonEmpty[0].toLowerCase()
  return first === 'name' || first === 'item' || first === 'item name' || first === 'subitems' || first === 'task' || first === 'group'
}

function parseMondayMatrix(matrix: string[][], fallbackBoardName: string): {
  boardName: string
  headers: string[]
  items: ParsedItemRow[]
} {
  const nonEmptyRows = matrix.filter((r) => r.some((c) => c.trim() !== ''))
  if (nonEmptyRows.length === 0) throw badRequest('Monday.com file is empty')

  // Case 1: Flat CSV/XLSX where row 0 is already a column header row
  if (isHeaderRow(nonEmptyRows[0])) {
    const headers = nonEmptyRows[0].map((h) => h.trim()).filter(Boolean)
    const groupKey = findKey(headers, ['group', 'group name', 'section'])
    const items: ParsedItemRow[] = []
    for (let i = 1; i < nonEmptyRows.length; i++) {
      const row = nonEmptyRows[i]
      const record: Record<string, string> = {}
      headers.forEach((h, idx) => {
        record[h] = (row[idx] ?? '').trim()
      })
      items.push({
        group: (groupKey ? record[groupKey] : '') || 'Group 1',
        record,
        isSubitemSection: false,
      })
    }
    return { boardName: fallbackBoardName, headers, items }
  }

  // Case 2: Standard Monday.com XLSX/CSV layout:
  // Row 0: Board title (single cell)
  // Group title row (single cell), followed by header row ("Name", "Person", "Status", ...), followed by item rows
  let boardName = fallbackBoardName
  let startIdx = 0
  const firstNonEmpty = nonEmptyRows[0].map((c) => c.trim()).filter(Boolean)
  if (firstNonEmpty.length === 1) {
    boardName = firstNonEmpty[0].slice(0, 200)
    startIdx = 1
  }

  let currentGroup = 'Group 1'
  let currentHeaders: string[] = []
  let inSubitems = false
  const allHeaders = new Set<string>()
  const items: ParsedItemRow[] = []

  for (let i = startIdx; i < nonEmptyRows.length; i++) {
    const row = nonEmptyRows[i]
    const nonEmpty = row.map((c) => c.trim()).filter(Boolean)
    if (nonEmpty.length === 0) continue

    if (isHeaderRow(row)) {
      currentHeaders = row.map((h) => h.trim())
      inSubitems = nonEmpty[0].toLowerCase() === 'subitems'
      for (const h of currentHeaders) {
        if (h) allHeaders.add(h)
      }
      continue
    }

    // Single-cell row before a header row is a Group heading (or "Subitems")
    if (nonEmpty.length === 1) {
      if (nonEmpty[0].toLowerCase() === 'subitems') {
        inSubitems = true
      } else {
        currentGroup = nonEmpty[0].slice(0, 120)
        inSubitems = false
      }
      continue
    }

    if (currentHeaders.length === 0) continue
    const record: Record<string, string> = {}
    currentHeaders.forEach((h, idx) => {
      if (h) record[h] = (row[idx] ?? '').trim()
    })
    items.push({ group: currentGroup, record, isSubitemSection: inSubitems })
  }

  return { boardName, headers: [...allHeaders], items }
}

function normalizeMondaySheet(
  matrix: string[][],
  fallbackBoardName: string,
  membersByKey: Map<string, ImportBundleMember>,
  warnings: string[],
): ImportBundleBoard {
  const { boardName, headers, items } = parseMondayMatrix(matrix, fallbackBoardName)
  if (items.length === 0) throw badRequest('No items found in Monday.com export')

  const nameKey = findKey(headers, ['name', 'item', 'item name', 'task']) ?? headers[0]
  const groupKey = findKey(headers, ['group', 'group name', 'section'])
  const subitemsKey = findKey(headers, ['subitems', 'subitem'])
  const parentKey = findKey(headers, ['parent item', 'parent', 'parent task'])
  const personKey = findKey(headers, ['person', 'people', 'owner', 'assignee', 'assigned to'])
  const dateKey = findKey(headers, ['date', 'due date', 'due'])
  const startDateKey = findKey(headers, ['start date', 'start'])
  const timelineKey = findKey(headers, ['timeline', 'date range'])
  const statusKey = findKey(headers, ['status', 'state'])
  const depKey = findKey(headers, ['dependency', 'dependencies', 'blocked by'])
  const updatesKey = findKey(headers, ['updates', 'comments', 'notes', 'description'])

  const reserved = new Set(
    [nameKey, groupKey, subitemsKey, parentKey, personKey, dateKey, startDateKey, timelineKey, depKey, updatesKey]
      .filter((k): k is string => !!k)
      .map((k) => k.toLowerCase()),
  )

  // Keep Status as a select custom field in addition to mapping it to labels
  const customHeaders = headers.filter((h) => !reserved.has(h.toLowerCase()))
  const customFields: ImportBundleCustomFieldDef[] = customHeaders.map((h, idx) => {
    const vals = items.map((it) => it.record[h] ?? '')
    const isStatus = statusKey && h.toLowerCase() === statusKey.toLowerCase()
    const inferred = isStatus
      ? { fieldType: 'select' as const, options: [...new Set(vals.map((v) => v.trim()).filter(Boolean))] }
      : inferCustomFieldType(vals)
    return {
      sourceId: 'mon_cf_' + (idx + 1),
      name: h.slice(0, 120),
      fieldType: inferred.fieldType,
      options: inferred.options,
      position: (idx + 1) * 1024,
    }
  })
  const cfByHeader = new Map(customHeaders.map((h, i) => [h, customFields[i]]))

  const listMap = new Map<string, ImportBundleList>()
  const ensureList = (groupName: string): ImportBundleList => {
    const clean = (groupName || 'Group 1').trim().slice(0, 120)
    const key = clean.toLowerCase()
    let list = listMap.get(key)
    if (!list) {
      list = { sourceId: 'mon_grp_' + (listMap.size + 1), name: clean, pos: (listMap.size + 1) * 1024, closed: false }
      listMap.set(key, list)
    }
    return list
  }

  const ensureMember = (rawName: string): string | null => {
    const clean = rawName.trim()
    if (!clean) return null
    const key = clean.toLowerCase()
    let m = membersByKey.get(key)
    if (!m) {
      const isEmail = clean.includes('@')
      const base = isEmail ? clean.split('@')[0] : clean
      m = {
        sourceId: 'mon_m_' + (membersByKey.size + 1),
        username: normalizeUsername(base) || 'member' + (membersByKey.size + 1),
        fullName: clean.slice(0, 80),
        email: isEmail ? clean.toLowerCase() : null,
        isBoardAdmin: false,
      }
      membersByKey.set(key, m)
    }
    return m.sourceId
  }

  const labelMap = new Map<string, ImportBundleLabel>()
  const ensureStatusLabel = (statusText: string): string => {
    const clean = statusText.trim().slice(0, 60)
    const key = clean.toLowerCase()
    let lbl = labelMap.get(key)
    if (!lbl) {
      lbl = { sourceId: 'mon_lb_' + (labelMap.size + 1), name: clean, color: statusColor(clean, labelMap.size) }
      labelMap.set(key, lbl)
    }
    return lbl.sourceId
  }

  const cards: ImportBundleCard[] = []
  const comments: ImportBundleComment[] = []
  const cardByName = new Map<string, string>()
  const pendingDeps: Array<{ cardId: string; refs: string[] }> = []
  const pendingParents: Array<{ card: ImportBundleCard; parentName: string }> = []
  let lastParentCardId: string | null = null

  items.forEach((item, idx) => {
    const rawName = (item.record[nameKey] || (subitemsKey ? item.record[subitemsKey] : '') || '').trim()
    if (!rawName) return
    const list = ensureList(item.group)
    const cardId = 'mon_item_' + (cards.length + 1)

    const people = personKey
      ? (item.record[personKey] ?? '')
          .split(/[,;\n]/)
          .map((s) => ensureMember(s))
          .filter((x): x is string => !!x)
      : []

    let start: string | null = startDateKey ? parseFlexibleDate(item.record[startDateKey]) : null
    let due: string | null = dateKey ? parseFlexibleDate(item.record[dateKey]) : null
    if (timelineKey && item.record[timelineKey]) {
      const tl = parseTimeline(item.record[timelineKey])
      if (!start && tl.start) start = tl.start
      if (!due && tl.due) due = tl.due
    }

    const statusVal = statusKey ? (item.record[statusKey] ?? '').trim() : ''
    const labelSourceIds = statusVal ? [ensureStatusLabel(statusVal)] : []
    const dueComplete = ['done', 'complete', 'completed'].includes(statusVal.toLowerCase())

    const customValues: Record<string, CustomFieldValue> = {}
    for (const h of customHeaders) {
      const v = (item.record[h] ?? '').trim()
      if (!v) continue
      const cf = cfByHeader.get(h)!
      if (cf.fieldType === 'number') {
        const n = Number(v.replace(/[$,%\s]/g, '').replace(/,/g, ''))
        customValues[cf.sourceId] = Number.isFinite(n) ? n : v
      } else if (cf.fieldType === 'checkbox') {
        customValues[cf.sourceId] = ['true', 'yes', '1', 'x', 'checked', 'v'].includes(v.toLowerCase())
      } else {
        customValues[cf.sourceId] = v
      }
    }

    const card: ImportBundleCard = {
      sourceId: cardId,
      name: rawName.slice(0, 500),
      desc: '',
      listSourceId: list.sourceId,
      pos: (idx + 1) * 1024,
      closed: false,
      start,
      due,
      dueComplete,
      idShort: null,
      shortLink: null,
      memberSourceIds: people,
      labelSourceIds,
      attachments: [],
      customValues,
      createdAt: null,
      updatedAt: null,
    }

    if (item.isSubitemSection && lastParentCardId) {
      card.parentCardSourceId = lastParentCardId
    } else if (parentKey && item.record[parentKey]) {
      pendingParents.push({ card, parentName: item.record[parentKey] })
    } else {
      lastParentCardId = cardId
    }

    cards.push(card)
    if (!cardByName.has(rawName.toLowerCase())) cardByName.set(rawName.toLowerCase(), cardId)

    // Inline subitems column (e.g., "Subitem A, Subitem B")
    if (subitemsKey && !item.isSubitemSection && item.record[subitemsKey]) {
      const subNames = item.record[subitemsKey]
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      subNames.forEach((subName, sIdx) => {
        const subId = cardId + '_sub_' + (sIdx + 1)
        cards.push({
          sourceId: subId,
          name: subName.slice(0, 500),
          desc: '',
          listSourceId: list.sourceId,
          parentCardSourceId: cardId,
          pos: (idx + 1) * 1024 + (sIdx + 1) * 10,
          closed: false,
          start: null,
          due: null,
          dueComplete: false,
          idShort: null,
          shortLink: null,
          memberSourceIds: [],
          labelSourceIds: [],
          attachments: [],
          customValues: {},
          createdAt: null,
          updatedAt: null,
        })
        if (!cardByName.has(subName.toLowerCase())) cardByName.set(subName.toLowerCase(), subId)
      })
    }

    if (depKey && item.record[depKey]) {
      const refs = item.record[depKey]
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (refs.length) pendingDeps.push({ cardId, refs })
    }

    if (updatesKey && item.record[updatesKey]) {
      const parts = item.record[updatesKey]
        .split(/\n{2,}|\s*\|\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
      parts.forEach((text, cIdx) => {
        comments.push({
          sourceId: cardId + '_cm_' + (cIdx + 1),
          cardSourceId: cardId,
          memberSourceId: null,
          authorName: null,
          text: text.slice(0, 20000),
          date: null,
        })
      })
    }
  })

  for (const { card, parentName } of pendingParents) {
    const pid = cardByName.get(parentName.trim().toLowerCase())
    if (pid && pid !== card.sourceId) card.parentCardSourceId = pid
    else warnings.push('Could not match Parent Item "' + parentName + '" for "' + card.name + '".')
  }

  const dependencies: ImportBundleDependency[] = []
  const seenDeps = new Set<string>()
  for (const { cardId, refs } of pendingDeps) {
    for (const ref of refs) {
      const predId = cardByName.get(ref.toLowerCase())
      if (predId && predId !== cardId) {
        const k = predId + '->' + cardId
        if (!seenDeps.has(k)) {
          seenDeps.add(k)
          dependencies.push({ predecessorSourceId: predId, successorSourceId: cardId, depType: 'FS' })
        }
      }
    }
  }

  return {
    sourceId: null,
    name: boardName,
    desc: '',
    shortLink: null,
    url: null,
    closed: false,
    suggestedVisibility: 'workspace',
    defaultView: 'table',
    viewPreset: 'monday',
    lists: [...listMap.values()],
    cards,
    labels: [...labelMap.values()],
    customFields,
    dependencies,
    checklists: [],
    comments,
  }
}

export const mondayAdapter: ImportAdapter = {
  id: 'monday',
  label: 'Monday.com CSV / XLSX',
  modes: ['file'],

  detect({ filename, content }) {
    const lower = (filename ?? '').toLowerCase()
    if (lower.endsWith('.xlsx')) return true
    if (content instanceof Uint8Array && isZipBuffer(content)) return true
    if (typeof content === 'string') {
      const head = content.slice(0, 400).toLowerCase()
      if ((head.includes('status') && head.includes('person')) || head.includes('subitems') || head.includes('timeline')) {
        return true
      }
    }
    return lower.includes('monday')
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    const fallbackName = context?.filename
      ? context.filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Monday Import'
      : 'Monday Import'

    const membersByKey = new Map<string, ImportBundleMember>()
    const warnings: string[] = []
    const boards: ImportBundleBoard[] = []

    let bytes: Uint8Array | null = null
    if (input instanceof Uint8Array) {
      bytes = input
    } else if (input && typeof input === 'object' && 'base64' in input && typeof (input as { base64: unknown }).base64 === 'string') {
      bytes = Buffer.from((input as { base64: string }).base64, 'base64')
    }

    if (bytes && isZipBuffer(bytes)) {
      const sheets = parseXlsx(bytes)
      for (const sheet of sheets) {
        if (sheet.rows.length === 0) continue
        const sheetFallback = sheets.length === 1 ? fallbackName : sheet.name || fallbackName
        boards.push(normalizeMondaySheet(sheet.rows, sheetFallback, membersByKey, warnings))
      }
    } else if (typeof input === 'string' && input.trim()) {
      const matrix = parseCsv(input)
      boards.push(normalizeMondaySheet(matrix, fallbackName, membersByKey, warnings))
    } else {
      throw badRequest('Monday.com import expects a CSV text or XLSX file')
    }

    if (boards.length === 0) throw badRequest('No importable boards found in Monday.com file')

    return {
      sourceKind: 'monday',
      mode: context?.mode ?? 'file',
      boards,
      members: [...membersByKey.values()],
      warnings,
      unmappedFields: [],
    }
  },
}
