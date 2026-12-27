import type { CustomFieldValue, ImportMode } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { badRequest } from '../util/errors'
import { inferCustomFieldType, parseCsv, parseCsvRecords, parseFlexibleDate } from './csv'
import type {
  ImportAdapter,
  ImportBundleCard,
  ImportBundleCustomFieldDef,
  ImportBundleLabel,
  ImportBundleList,
  ImportBundleMember,
  WaypointImportBundle,
} from './types'

const NAME_CANDIDATES = ['name', 'task', 'title', 'item', 'project', 'record']
const STATUS_CANDIDATES = ['status', 'stage', 'state']
const OWNER_CANDIDATES = ['owner', 'assignee', 'assigned to', 'lead', 'person']
const START_CANDIDATES = ['start date', 'start']
const DUE_CANDIDATES = ['due date', 'deadline', 'due', 'end date', 'target date']
const TAG_CANDIDATES = ['tags', 'tag', 'category', 'labels']
const NOTES_CANDIDATES = ['notes', 'description', 'details', 'summary']

const DONE_STATUSES = new Set(['done', 'complete', 'completed', 'published', 'shipped', 'closed'])

function findHeader(headers: string[], candidates: string[]): string | null {
  for (const h of headers) {
    if (candidates.includes(h.trim().toLowerCase())) return h
  }
  return null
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

export const airtableAdapter: ImportAdapter = {
  id: 'airtable',
  label: 'Airtable Table CSV',
  modes: ['file'],

  detect({ filename, content }) {
    if (typeof content !== 'string') return false
    const trimmed = content.trimStart()
    if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return false
    const lower = (filename ?? '').toLowerCase()
    if (lower.includes('airtable') && lower.endsWith('.csv')) return true
    if (lower.includes('grid view') && lower.endsWith('.csv')) return true
    const matrix = parseCsv(content.slice(0, 4096))
    const headers = (matrix[0] ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean)
    if (headers.length < 2) return false
    const hasName = headers.some((h) => NAME_CANDIDATES.includes(h))
    const hasTrackerCol = headers.some(
      (h) =>
        STATUS_CANDIDATES.includes(h) ||
        OWNER_CANDIDATES.includes(h) ||
        DUE_CANDIDATES.includes(h) ||
        START_CANDIDATES.includes(h) ||
        TAG_CANDIDATES.includes(h) ||
        NOTES_CANDIDATES.includes(h),
    )
    return hasName && hasTrackerCol
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    if (typeof input !== 'string' || !input.trim()) {
      throw badRequest('Airtable import expects a non-empty CSV file')
    }
    const { headers, rows } = parseCsvRecords(input)
    if (headers.length === 0 || rows.length === 0) {
      throw badRequest('Airtable CSV has no rows to import')
    }

    const cleanedFilename = context?.filename
      ? context.filename
          .replace(/\.[^.]+$/, '')
          .replace(/[-_\s]*grid view$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim()
      : ''
    const boardName = (cleanedFilename || 'Airtable Import').slice(0, 200)

    const nameKey = findHeader(headers, NAME_CANDIDATES) ?? headers[0]
    const statusKey = findHeader(headers, STATUS_CANDIDATES)
    const ownerKey = findHeader(headers, OWNER_CANDIDATES)
    const startKey = findHeader(headers, START_CANDIDATES)
    const dueKey = findHeader(headers, DUE_CANDIDATES)
    const tagKey = findHeader(headers, TAG_CANDIDATES)
    const notesKey = findHeader(headers, NOTES_CANDIDATES)

    const reserved = new Set(
      [nameKey, statusKey, ownerKey, startKey, dueKey, tagKey, notesKey]
        .filter((k): k is string => !!k)
        .map((k) => k.toLowerCase()),
    )

    const customHeaders = headers.filter((h) => !reserved.has(h.toLowerCase()))
    const customFields: ImportBundleCustomFieldDef[] = customHeaders.map((h, idx) => {
      const vals = rows.map((r) => r[h] ?? '')
      const inferred = inferCustomFieldType(vals)
      return {
        sourceId: 'at_cf_' + (idx + 1),
        name: h.slice(0, 120),
        fieldType: inferred.fieldType,
        options: inferred.options,
        position: (idx + 1) * 1024,
      }
    })
    const cfByHeader = new Map(customHeaders.map((h, i) => [h, customFields[i]]))

    const listMap = new Map<string, ImportBundleList>()
    const ensureList = (statusName: string): ImportBundleList => {
      const clean = (statusName || 'Records').trim().slice(0, 120)
      const key = clean.toLowerCase()
      let list = listMap.get(key)
      if (!list) {
        list = {
          sourceId: 'at_st_' + (listMap.size + 1),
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
      if (!clean) return null
      const key = clean.toLowerCase()
      let m = memberMap.get(key)
      if (!m) {
        const isEmail = clean.includes('@')
        const base = isEmail ? clean.split('@')[0] : clean
        m = {
          sourceId: 'at_m_' + (memberMap.size + 1),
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
    const ensureLabel = (name: string): string => {
      const clean = name.trim().slice(0, 60)
      const key = clean.toLowerCase()
      let lbl = labelMap.get(key)
      if (!lbl) {
        const color = LABEL_COLOR_KEYS[labelMap.size % LABEL_COLOR_KEYS.length] ?? 'blue'
        lbl = { sourceId: 'at_lb_' + (labelMap.size + 1), name: clean, color }
        labelMap.set(key, lbl)
      }
      return lbl.sourceId
    }

    const cards: ImportBundleCard[] = rows.map((row, idx) => {
      const name = (row[nameKey] || 'Record ' + (idx + 1)).slice(0, 500)
      const status = statusKey ? row[statusKey] : ''
      const list = ensureList(status || 'Records')

      const memberSourceIds: string[] = []
      if (ownerKey && row[ownerKey]) {
        for (const person of row[ownerKey].split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
          const mid = ensureMember(person)
          if (mid && !memberSourceIds.includes(mid)) memberSourceIds.push(mid)
        }
      }

      const labelIds: string[] = []
      if (tagKey && row[tagKey]) {
        for (const tag of row[tagKey].split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
          const lid = ensureLabel(tag)
          if (!labelIds.includes(lid)) labelIds.push(lid)
        }
      }

      const customValues: Record<string, CustomFieldValue> = {}
      for (const h of customHeaders) {
        const raw = row[h] ?? ''
        if (!raw.trim()) continue
        const cf = cfByHeader.get(h)!
        customValues[cf.sourceId] = coerceCustomValue(cf.fieldType, raw)
      }

      return {
        sourceId: 'at_row_' + (idx + 1),
        name,
        desc: (notesKey ? row[notesKey] : '').slice(0, 40000),
        listSourceId: list.sourceId,
        parentCardSourceId: null,
        pos: (idx + 1) * 1024,
        closed: false,
        start: startKey ? parseFlexibleDate(row[startKey]) : null,
        due: dueKey ? parseFlexibleDate(row[dueKey]) : null,
        dueComplete: DONE_STATUSES.has(status.trim().toLowerCase()),
        idShort: null,
        shortLink: null,
        memberSourceIds,
        labelSourceIds: labelIds,
        attachments: [],
        customValues,
        createdAt: null,
        updatedAt: null,
      }
    })

    return {
      sourceKind: 'airtable',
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
          defaultView: 'table',
          viewPreset: 'airtable',
          lists: [...listMap.values()],
          cards,
          labels: [...labelMap.values()],
          customFields,
          dependencies: [],
          checklists: [],
          comments: [],
        },
      ],
      members: [...memberMap.values()],
      warnings: [],
      unmappedFields: [],
    }
  },
}
