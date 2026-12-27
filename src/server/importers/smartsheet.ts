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

export interface ParsedSmartsheetPredecessor {
  row: number
  depType: 'FS' | 'SS' | 'FF' | 'SF'
  lagDays: number
}

/**
 * Parses Smartsheet predecessor notation:
 *   "3", "3FS", "3SS+2d", "3FF-1d", "3SF+1w", "3, 5FS+1d"
 * Row numbers are 1-based data row indices (matching Smartsheet UI row numbers).
 */
export function parseSmartsheetPredecessors(raw: string): ParsedSmartsheetPredecessor[] {
  if (!raw || !raw.trim()) return []
  const tokens = raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const result: ParsedSmartsheetPredecessor[] = []
  for (const token of tokens) {
    const m = token.match(/^(\d+)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+(?:\.\d+)?)\s*([dw])?)?$/i)
    if (!m) continue
    const row = Number(m[1])
    if (!Number.isInteger(row) || row < 1) continue
    const depType = ((m[2] ?? 'FS').toUpperCase() as 'FS' | 'SS' | 'FF' | 'SF')
    let lagDays = 0
    if (m[3] && m[4]) {
      const sign = m[3] === '-' ? -1 : 1
      const num = Number(m[4])
      const unit = (m[5] ?? 'd').toLowerCase()
      if (Number.isFinite(num)) {
        lagDays = Math.round(sign * num * (unit === 'w' ? 7 : 1))
      }
    }
    result.push({ row, depType, lagDays })
  }
  return result
}

function parsePercentComplete(raw: string): number | undefined {
  const s = raw.trim()
  if (!s) return undefined
  const hasPct = s.endsWith('%')
  const num = Number(s.replace(/%/g, '').trim())
  if (!Number.isFinite(num)) return undefined
  const scaled = !hasPct && num > 0 && num <= 1 ? num * 100 : num
  return Math.max(0, Math.min(100, Math.round(scaled)))
}

function parseDurationDays(raw: string): number | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|week|weeks|h|hr|hrs|hour|hours)?$/)
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isFinite(num)) return null
  const unit = m[2] ?? 'd'
  if (unit.startsWith('w')) return num * 7
  if (unit.startsWith('h')) return num / 8
  return num
}

function findHeader(headers: string[], candidates: string[]): string | null {
  for (const h of headers) {
    if (candidates.includes(h.trim().toLowerCase())) return h
  }
  return null
}

function hasSmartsheetHeaders(rawRow: string[]): boolean {
  const set = new Set(rawRow.map((c) => c.trim().toLowerCase()).filter(Boolean))
  if (set.size < 2) return false
  if (
    set.has('predecessors') &&
    (set.has('task name') ||
      set.has('primary') ||
      set.has('start') ||
      set.has('start date') ||
      set.has('finish') ||
      set.has('end') ||
      set.has('end date') ||
      set.has('duration') ||
      set.has('% complete'))
  ) {
    return true
  }
  if (set.has('% complete') && set.has('duration')) return true
  if (
    set.has('task name') &&
    set.has('assigned to') &&
    (set.has('start') || set.has('start date')) &&
    (set.has('finish') || set.has('end') || set.has('end date'))
  ) {
    return true
  }
  return false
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

function normalizeSmartsheetMatrix(
  matrix: string[][],
  boardName: string,
  membersByKey: Map<string, ImportBundleMember>,
  warnings: string[],
): ImportBundleBoard {
  const nonEmpty = matrix.filter((r) => r.some((c) => c.trim() !== ''))
  if (nonEmpty.length < 2) throw badRequest('Smartsheet file has no task rows to import')

  const headers = nonEmpty[0].map((h) => h.trim())
  const records: Record<string, string>[] = []
  for (let r = 1; r < nonEmpty.length; r++) {
    const row = nonEmpty[r]
    const rec: Record<string, string> = {}
    headers.forEach((h, cIdx) => {
      if (h) rec[h] = (row[cIdx] ?? '').trim()
    })
    records.push(rec)
  }

  const validHeaders = headers.filter(Boolean)
  const nameKey = findHeader(validHeaders, ['task name', 'primary', 'task', 'name', 'title']) ?? validHeaders[0]
  const statusKey = findHeader(validHeaders, ['status', 'state', 'phase', 'section'])
  const startKey = findHeader(validHeaders, ['start', 'start date'])
  const endKey = findHeader(validHeaders, ['end', 'finish', 'end date', 'finish date', 'due date', 'due'])
  const durationKey = findHeader(validHeaders, ['duration'])
  const pctKey = findHeader(validHeaders, ['% complete', 'percent complete', 'complete', 'progress'])
  const predKey = findHeader(validHeaders, ['predecessors', 'predecessor'])
  const assigneeKey = findHeader(validHeaders, ['assigned to', 'assignee', 'owner', 'contact'])
  const commentsKey = findHeader(validHeaders, ['comments', 'comment'])
  const notesKey = findHeader(validHeaders, ['notes', 'description'])

  const reserved = new Set(
    [nameKey, statusKey, startKey, endKey, pctKey, predKey, assigneeKey, commentsKey, notesKey]
      .filter((k): k is string => !!k)
      .map((k) => k.toLowerCase()),
  )

  const customHeaders = validHeaders.filter((h) => !reserved.has(h.toLowerCase()))
  const customFields: ImportBundleCustomFieldDef[] = customHeaders.map((h, idx) => {
    const vals = records.map((r) => r[h] ?? '')
    const inferred = inferCustomFieldType(vals)
    return {
      sourceId: 'ss_cf_' + (idx + 1),
      name: h.slice(0, 120),
      fieldType: inferred.fieldType,
      options: inferred.options,
      position: (idx + 1) * 1024,
    }
  })
  const cfByHeader = new Map(customHeaders.map((h, i) => [h, customFields[i]]))

  const listMap = new Map<string, ImportBundleList>()
  const ensureList = (name: string): ImportBundleList => {
    const clean = (name || 'Tasks').trim().slice(0, 120)
    const key = clean.toLowerCase()
    let list = listMap.get(key)
    if (!list) {
      list = {
        sourceId: 'ss_st_' + (listMap.size + 1),
        name: clean,
        pos: (listMap.size + 1) * 1024,
        closed: false,
      }
      listMap.set(key, list)
    }
    return list
  }

  const ensureMember = (raw: string): string | null => {
    const clean = raw.trim()
    if (!clean) return null
    const key = clean.toLowerCase()
    let m = membersByKey.get(key)
    if (!m) {
      const isEmail = clean.includes('@')
      const base = isEmail ? clean.split('@')[0] : clean
      m = {
        sourceId: 'ss_m_' + (membersByKey.size + 1),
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
  const cards: ImportBundleCard[] = []
  const comments: ImportBundleComment[] = []
  const cardByRowNum = new Map<number, string>()
  const pendingPreds: Array<{ cardId: string; cardName: string; raw: string }> = []

  records.forEach((rec, idx) => {
    const rowNum = idx + 1 // 1-based Smartsheet data row number
    const name = (rec[nameKey] || 'Row ' + rowNum).slice(0, 500)
    const cardId = 'ss_row_' + rowNum
    const status = statusKey ? rec[statusKey] : ''
    const list = ensureList(status || 'Tasks')

    const memberSourceIds: string[] = []
    if (assigneeKey && rec[assigneeKey]) {
      for (const person of rec[assigneeKey].split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
        const mid = ensureMember(person)
        if (mid && !memberSourceIds.includes(mid)) memberSourceIds.push(mid)
      }
    }

    const percentComplete = pctKey ? parsePercentComplete(rec[pctKey] ?? '') : undefined
    const durationDays = durationKey ? parseDurationDays(rec[durationKey] ?? '') : null
    const isMilestone = durationDays === 0
    const dueComplete =
      percentComplete === 100 ||
      ['complete', 'completed', 'done', 'closed'].includes(status.trim().toLowerCase())

    const customValues: Record<string, CustomFieldValue> = {}
    for (const h of customHeaders) {
      const raw = rec[h] ?? ''
      if (!raw.trim()) continue
      const cf = cfByHeader.get(h)!
      customValues[cf.sourceId] = coerceCustomValue(cf.fieldType, raw)
    }

    const card: ImportBundleCard = {
      sourceId: cardId,
      name,
      desc: (notesKey ? rec[notesKey] : '').slice(0, 40000),
      listSourceId: list.sourceId,
      parentCardSourceId: null,
      pos: rowNum * 1024,
      closed: false,
      start: startKey ? parseFlexibleDate(rec[startKey]) : null,
      due: endKey ? parseFlexibleDate(rec[endKey]) : null,
      dueComplete,
      percentComplete,
      isMilestone,
      idShort: null,
      shortLink: null,
      memberSourceIds,
      labelSourceIds: [],
      attachments: [],
      customValues,
      createdAt: null,
      updatedAt: null,
    }
    cards.push(card)
    cardByRowNum.set(rowNum, cardId)

    if (predKey && rec[predKey]) {
      pendingPreds.push({ cardId, cardName: name, raw: rec[predKey] })
    }

    if (commentsKey && rec[commentsKey]) {
      const parts = rec[commentsKey]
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

  const dependencies: ImportBundleDependency[] = []
  const seenDeps = new Set<string>()
  for (const item of pendingPreds) {
    const parsed = parseSmartsheetPredecessors(item.raw)
    for (const p of parsed) {
      const predId = cardByRowNum.get(p.row)
      if (!predId || predId === item.cardId) {
        warnings.push('Could not match Smartsheet predecessor row ' + p.row + ' for "' + item.cardName + '".')
        continue
      }
      const k = predId + '->' + item.cardId
      if (!seenDeps.has(k)) {
        seenDeps.add(k)
        dependencies.push({
          predecessorSourceId: predId,
          successorSourceId: item.cardId,
          depType: p.depType,
          lagDays: p.lagDays,
        })
      }
    }
  }

  return {
    sourceId: null,
    name: boardName.slice(0, 200),
    desc: '',
    shortLink: null,
    url: null,
    closed: false,
    suggestedVisibility: 'workspace',
    defaultView: 'gantt',
    viewPreset: 'smartsheet',
    lists: [...listMap.values()],
    cards,
    labels: [...labelMap.values()],
    customFields,
    dependencies,
    checklists: [],
    comments,
  }
}

export const smartsheetAdapter: ImportAdapter = {
  id: 'smartsheet',
  label: 'Smartsheet CSV / XLSX',
  modes: ['file'],

  detect({ filename, content }) {
    const lower = (filename ?? '').toLowerCase()
    if (lower.includes('smartsheet') && (lower.endsWith('.csv') || lower.endsWith('.xlsx'))) return true
    if (content instanceof Uint8Array && isZipBuffer(content)) {
      try {
        const sheets = parseXlsx(content)
        const firstNonEmpty = sheets[0]?.rows.find((r) => r.some((c) => c.trim() !== ''))
        if (firstNonEmpty && hasSmartsheetHeaders(firstNonEmpty)) return true
      } catch {
        return false
      }
      return false
    }
    if (typeof content === 'string') {
      const matrix = parseCsv(content.slice(0, 4096))
      const firstNonEmpty = matrix.find((r) => r.some((c) => c.trim() !== ''))
      if (firstNonEmpty && hasSmartsheetHeaders(firstNonEmpty)) return true
    }
    return false
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    const fallbackName = context?.filename
      ? context.filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Smartsheet Import'
      : 'Smartsheet Import'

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
        if (sheet.rows.filter((r) => r.some((c) => c.trim() !== '')).length < 2) continue
        const sheetName = sheets.length === 1 ? fallbackName : sheet.name || fallbackName
        boards.push(normalizeSmartsheetMatrix(sheet.rows, sheetName, membersByKey, warnings))
      }
    } else if (typeof input === 'string' && input.trim()) {
      const matrix = parseCsv(input)
      boards.push(normalizeSmartsheetMatrix(matrix, fallbackName, membersByKey, warnings))
    } else {
      throw badRequest('Smartsheet import expects a CSV text or XLSX file')
    }

    if (boards.length === 0) throw badRequest('No importable sheets found in Smartsheet file')

    return {
      sourceKind: 'smartsheet',
      mode: context?.mode ?? 'file',
      boards,
      members: [...membersByKey.values()],
      warnings,
      unmappedFields: [],
    }
  },
}
