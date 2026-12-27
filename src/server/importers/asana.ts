import { formatImportedBoardTitle } from './title'
import type { CustomFieldValue, ImportMode } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { badRequest } from '../util/errors'
import { inferCustomFieldType, parseCsvRecords, parseFlexibleDate } from './csv'
import type {
  ImportAdapter,
  ImportBundleCard,
  ImportBundleCustomFieldDef,
  ImportBundleDependency,
  ImportBundleLabel,
  ImportBundleList,
  ImportBundleMember,
  WaypointImportBundle,
} from './types'

const STANDARD_ASANA_COLUMNS = new Set([
  'task id',
  'created at',
  'completed at',
  'last modified',
  'name',
  'section/column',
  'section',
  'column',
  'assignee',
  'assignee email',
  'start date',
  'due date',
  'tags',
  'notes',
  'projects',
  'parent task',
  'blocked by (dependencies)',
  'blocking (dependencies)',
  'dependencies',
  'blocked by',
  'blocking',
])

function col(row: Record<string, string>, candidates: string[]): string {
  for (const key of Object.keys(row)) {
    if (candidates.includes(key.toLowerCase())) return row[key] ?? ''
  }
  return ''
}

function splitMulti(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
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

export const asanaAdapter: ImportAdapter = {
  id: 'asana',
  label: 'Asana CSV',
  modes: ['file'],

  detect({ filename, content }) {
    if (typeof content !== 'string') return false
    const firstLine = content.split(/\r?\n/, 1)[0]?.toLowerCase() ?? ''
    if (firstLine.includes('task id') && firstLine.includes('section/column')) return true
    if (firstLine.includes('assignee email') && firstLine.includes('parent task')) return true
    if (filename && filename.toLowerCase().includes('asana') && filename.toLowerCase().endsWith('.csv')) return true
    return false
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    if (typeof input !== 'string' || !input.trim()) {
      throw badRequest('Asana import expects a non-empty CSV file')
    }
    const { headers, rows } = parseCsvRecords(input)
    if (headers.length === 0 || rows.length === 0) {
      throw badRequest('Asana CSV has no rows to import')
    }

    const warnings: string[] = []
    const unmappedFields: string[] = []

    const boardNameFromFile = context?.filename ? formatImportedBoardTitle(context.filename, '') : ''
    const firstProject = rows.map((r) => col(r, ['projects'])).find(Boolean)?.split(',')[0]?.trim() || ''
    const boardName = (firstProject || boardNameFromFile || 'Asana Import').slice(0, 200)

    const listMap = new Map<string, ImportBundleList>()
    const ensureList = (sectionName: string): ImportBundleList => {
      const clean = (sectionName || 'Tasks').trim().slice(0, 120)
      const key = clean.toLowerCase()
      let list = listMap.get(key)
      if (!list) {
        list = {
          sourceId: 'sec_' + (listMap.size + 1),
          name: clean,
          pos: (listMap.size + 1) * 1024,
          closed: false,
        }
        listMap.set(key, list)
      }
      return list
    }

    const memberMap = new Map<string, ImportBundleMember>()
    const ensureMember = (name: string, email: string): string | null => {
      const cleanName = name.trim()
      const cleanEmail = email.trim().toLowerCase()
      if (!cleanName && !cleanEmail) return null
      const key = cleanEmail || cleanName.toLowerCase()
      let m = memberMap.get(key)
      if (!m) {
        const displayName = (cleanName || cleanEmail.split('@')[0] || 'Imported member').slice(0, 80)
        const baseUser = cleanEmail ? cleanEmail.split('@')[0] : displayName
        m = {
          sourceId: 'asana_m_' + (memberMap.size + 1),
          username: normalizeUsername(baseUser) || 'member' + (memberMap.size + 1),
          fullName: displayName,
          email: cleanEmail || null,
          isBoardAdmin: false,
        }
        memberMap.set(key, m)
      }
      return m.sourceId
    }

    const labelMap = new Map<string, ImportBundleLabel>()
    const ensureLabel = (tagName: string): string => {
      const clean = tagName.trim().slice(0, 60)
      const key = clean.toLowerCase()
      let lbl = labelMap.get(key)
      if (!lbl) {
        const color = LABEL_COLOR_KEYS[labelMap.size % LABEL_COLOR_KEYS.length] ?? 'blue'
        lbl = { sourceId: 'asana_lb_' + (labelMap.size + 1), name: clean, color }
        labelMap.set(key, lbl)
      }
      return lbl.sourceId
    }

    // Identify custom field columns
    const customHeaders = headers.filter((h) => !STANDARD_ASANA_COLUMNS.has(h.toLowerCase()))
    const customFields: ImportBundleCustomFieldDef[] = customHeaders.map((header, idx) => {
      const values = rows.map((r) => r[header] ?? '')
      const inferred = inferCustomFieldType(values)
      return {
        sourceId: 'asana_cf_' + (idx + 1),
        name: header.slice(0, 120),
        fieldType: inferred.fieldType,
        options: inferred.options,
        position: (idx + 1) * 1024,
      }
    })
    const cfByHeader = new Map(customHeaders.map((h, i) => [h, customFields[i]]))

    // First pass: create cards and index by sourceId and lowercased name
    const cards: ImportBundleCard[] = []
    const cardByName = new Map<string, string>()
    const cardById = new Map<string, string>()
    const pendingParents: Array<{ card: ImportBundleCard; parentRef: string }> = []
    const pendingDeps: Array<{ cardSourceId: string; blockedBy: string[]; blocking: string[] }> = []

    rows.forEach((row, idx) => {
      const name = col(row, ['name']).trim()
      if (!name) return
      const taskId = col(row, ['task id']).trim() || 'asana_task_' + (idx + 1)
      const section = col(row, ['section/column', 'section', 'column']).trim()
      const list = ensureList(section || 'Tasks')

      const assigneeName = col(row, ['assignee'])
      const assigneeEmail = col(row, ['assignee email'])
      const memberId = ensureMember(assigneeName, assigneeEmail)

      const tagList = splitMulti(col(row, ['tags']))
      const labelSourceIds = tagList.map(ensureLabel)

      const completedAt = col(row, ['completed at'])
      const customValues: Record<string, CustomFieldValue> = {}
      for (const h of customHeaders) {
        const rawVal = row[h] ?? ''
        const cf = cfByHeader.get(h)!
        const coerced = coerceCustomValue(cf.fieldType, rawVal)
        if (coerced !== null) customValues[cf.sourceId] = coerced
      }

      const card: ImportBundleCard = {
        sourceId: taskId,
        name: name.slice(0, 500),
        desc: col(row, ['notes']).slice(0, 50000),
        listSourceId: list.sourceId,
        pos: (idx + 1) * 1024,
        closed: false,
        start: parseFlexibleDate(col(row, ['start date'])),
        due: parseFlexibleDate(col(row, ['due date'])),
        dueComplete: !!completedAt,
        idShort: null,
        shortLink: null,
        memberSourceIds: memberId ? [memberId] : [],
        labelSourceIds,
        attachments: [],
        customValues,
        createdAt: parseFlexibleDate(col(row, ['created at'])),
        updatedAt: parseFlexibleDate(col(row, ['last modified'])),
      }
      cards.push(card)
      cardById.set(taskId, taskId)
      if (!cardByName.has(name.toLowerCase())) cardByName.set(name.toLowerCase(), taskId)

      const parentRef = col(row, ['parent task']).trim()
      if (parentRef) pendingParents.push({ card, parentRef })

      const blockedBy = splitMulti(col(row, ['blocked by (dependencies)', 'blocked by', 'dependencies']))
      const blocking = splitMulti(col(row, ['blocking (dependencies)', 'blocking']))
      if (blockedBy.length || blocking.length) {
        pendingDeps.push({ cardSourceId: taskId, blockedBy, blocking })
      }
    })

    if (cards.length === 0) throw badRequest('No tasks with a Name column were found in this Asana CSV')

    const resolveTaskRef = (ref: string): string | null => {
      const trimmed = ref.trim()
      if (!trimmed) return null
      return cardById.get(trimmed) ?? cardByName.get(trimmed.toLowerCase()) ?? null
    }

    // Resolve parent tasks (subtasks)
    for (const { card, parentRef } of pendingParents) {
      const parentId = resolveTaskRef(parentRef)
      if (parentId && parentId !== card.sourceId) {
        card.parentCardSourceId = parentId
      } else {
        warnings.push('Could not match Parent Task "' + parentRef + '" for "' + card.name + '".')
      }
    }

    // Resolve dependencies
    const depSet = new Set<string>()
    const dependencies: ImportBundleDependency[] = []
    for (const entry of pendingDeps) {
      for (const predRef of entry.blockedBy) {
        const predId = resolveTaskRef(predRef)
        if (predId && predId !== entry.cardSourceId) {
          const k = predId + '->' + entry.cardSourceId
          if (!depSet.has(k)) {
            depSet.add(k)
            dependencies.push({ predecessorSourceId: predId, successorSourceId: entry.cardSourceId, depType: 'FS' })
          }
        }
      }
      for (const succRef of entry.blocking) {
        const succId = resolveTaskRef(succRef)
        if (succId && succId !== entry.cardSourceId) {
          const k = entry.cardSourceId + '->' + succId
          if (!depSet.has(k)) {
            depSet.add(k)
            dependencies.push({ predecessorSourceId: entry.cardSourceId, successorSourceId: succId, depType: 'FS' })
          }
        }
      }
    }

    return {
      sourceKind: 'asana',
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
          viewPreset: 'asana',
          lists: [...listMap.values()],
          cards,
          labels: [...labelMap.values()],
          customFields,
          dependencies,
          checklists: [],
          comments: [],
        },
      ],
      members: [...memberMap.values()],
      warnings,
      unmappedFields,
    }
  },
}
