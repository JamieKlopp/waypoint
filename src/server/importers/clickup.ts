import { formatImportedBoardTitle } from './title'
import type { CustomFieldValue, ImportMode } from '../../shared/types'
import { LABEL_COLOR_KEYS } from '../../shared/palette'
import { normalizeUsername } from '../../shared/mentions'
import { badRequest } from '../util/errors'
import { inferCustomFieldType, parseCsvRecords, parseFlexibleDate } from './csv'
import type {
  ImportAdapter,
  ImportBundleCard,
  ImportBundleChecklist,
  ImportBundleCustomFieldDef,
  ImportBundleDependency,
  ImportBundleLabel,
  ImportBundleList,
  ImportBundleMember,
  WaypointImportBundle,
} from './types'

const RESERVED_CLICKUP_HEADERS = new Set([
  'task id',
  'task name',
  'name',
  'task content',
  'description',
  'status',
  'list name',
  'folder name',
  'space name',
  'assignees',
  'assignee',
  'date created',
  'date created text',
  'date updated',
  'date updated text',
  'start date',
  'start date text',
  'due date',
  'due date text',
  'tags',
  'parent id',
  'parent',
  'checklists',
  'checklist',
  'dependencies',
  'waiting on',
  'blocked by',
  'blocking',
])

const PRIORITY_COLORS: Record<string, string> = {
  '1': 'red',
  urgent: 'red',
  '2': 'orange',
  high: 'orange',
  '3': 'blue',
  normal: 'blue',
  '4': 'gray',
  low: 'gray',
}

const DONE_STATUSES = new Set(['complete', 'completed', 'closed', 'done'])

function col(row: Record<string, string>, candidates: string[]): string {
  for (const key of Object.keys(row)) {
    if (candidates.includes(key.toLowerCase())) return row[key] ?? ''
  }
  return ''
}

function stripBrackets(raw: string): string {
  const t = raw.trim()
  if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1).trim()
  return t
}

function splitList(raw: string): string[] {
  const cleaned = stripBrackets(raw)
  if (!cleaned) return []
  return cleaned
    .split(/[,;\n]/)
    .map((s) => s.replace(/^['"]|['"]$/g, '').trim())
    .filter(Boolean)
}

function parseClickUpDate(raw: string | null | undefined): string | null {
  if (!raw) return null
  const s = raw.trim()
  if (!s) return null
  if (/^\d{12,13}$/.test(s)) {
    const ms = Number(s)
    if (Number.isFinite(ms)) return new Date(ms).toISOString()
  }
  return parseFlexibleDate(s)
}

function cleanClickUpFieldHeader(header: string): { name: string; typeHint: ImportBundleCustomFieldDef['fieldType'] | null } {
  const m = header.match(/^(.+?)\s*\((drop ?down|number|currency|date|checkbox|url|short text|text|labels?)\)$/i)
  if (!m) return { name: header.trim().slice(0, 120), typeHint: null }
  const name = m[1].trim().slice(0, 120)
  const hint = m[2].toLowerCase().replace(/\s+/g, '')
  if (hint === 'dropdown' || hint === 'label' || hint === 'labels') return { name, typeHint: 'select' }
  if (hint === 'number' || hint === 'currency') return { name, typeHint: 'number' }
  if (hint === 'date') return { name, typeHint: 'date' }
  if (hint === 'checkbox') return { name, typeHint: 'checkbox' }
  if (hint === 'url') return { name, typeHint: 'url' }
  return { name, typeHint: 'text' }
}

function coerceCustomValue(fieldType: ImportBundleCustomFieldDef['fieldType'], raw: string): CustomFieldValue {
  const v = stripBrackets(raw)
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

export const clickupAdapter: ImportAdapter = {
  id: 'clickup',
  label: 'ClickUp CSV',
  modes: ['file'],

  detect({ filename, content }) {
    if (typeof content !== 'string') return false
    const firstLine = content.split(/\r?\n/, 1)[0]?.toLowerCase() ?? ''
    if (firstLine.includes('task id') && firstLine.includes('task name')) return true
    if (firstLine.includes('task name') && firstLine.includes('list name') && firstLine.includes('status')) return true
    if (firstLine.includes('task content') && firstLine.includes('status')) return true
    if (filename && filename.toLowerCase().includes('clickup') && filename.toLowerCase().endsWith('.csv')) return true
    return false
  },

  normalize(input: unknown, context?: { filename?: string; mode?: ImportMode }): WaypointImportBundle {
    if (typeof input !== 'string' || !input.trim()) {
      throw badRequest('ClickUp import expects a non-empty CSV file')
    }
    const { headers, rows } = parseCsvRecords(input)
    if (headers.length === 0 || rows.length === 0) {
      throw badRequest('ClickUp CSV has no task rows to import')
    }

    const warnings: string[] = []
    const unmappedFields: string[] = []

    const boardNameFromFile = context?.filename ? formatImportedBoardTitle(context.filename, '') : ''
    const firstListName = rows.map((r) => col(r, ['list name', 'folder name', 'space name'])).find(Boolean) || ''
    const boardName = (firstListName || boardNameFromFile || 'ClickUp Import').slice(0, 200)

    const listMap = new Map<string, ImportBundleList>()
    const ensureList = (statusName: string): ImportBundleList => {
      const clean = (statusName || 'To Do').trim().slice(0, 120)
      const key = clean.toLowerCase()
      let list = listMap.get(key)
      if (!list) {
        list = {
          sourceId: 'cu_st_' + (listMap.size + 1),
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
          sourceId: 'cu_m_' + (memberMap.size + 1),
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
        lbl = { sourceId: 'cu_lb_' + (labelMap.size + 1), name: clean, color }
        labelMap.set(key, lbl)
      }
      return lbl.sourceId
    }

    const customHeaders = headers.filter((h) => !RESERVED_CLICKUP_HEADERS.has(h.toLowerCase()))
    const customFields: ImportBundleCustomFieldDef[] = customHeaders.map((h, idx) => {
      const { name, typeHint } = cleanClickUpFieldHeader(h)
      const vals = rows.map((r) => stripBrackets(r[h] ?? ''))
      const isPriority = h.toLowerCase() === 'priority'
      const inferred = isPriority
        ? { fieldType: 'select' as const, options: [...new Set(vals.map((v) => v.trim()).filter(Boolean))] }
        : typeHint
          ? {
              fieldType: typeHint,
              options: typeHint === 'select' ? [...new Set(vals.map((v) => v.trim()).filter(Boolean))] : [],
            }
          : inferCustomFieldType(vals)
      return {
        sourceId: 'cu_cf_' + (idx + 1),
        name,
        fieldType: inferred.fieldType,
        options: inferred.options,
        position: (idx + 1) * 1024,
      }
    })
    const cfByHeader = new Map(customHeaders.map((h, i) => [h, customFields[i]]))

    const cards: ImportBundleCard[] = []
    const checklists: ImportBundleChecklist[] = []
    const cardByRef = new Map<string, string>()
    const pendingParents: Array<{ card: ImportBundleCard; parentRef: string }> = []
    const pendingDeps: Array<{ cardId: string; waitingOn: string[]; blocking: string[] }> = []

    rows.forEach((row, idx) => {
      const taskId = col(row, ['task id'])
      const name = (col(row, ['task name', 'name']) || 'Untitled task').slice(0, 500)
      const cardId = taskId || 'cu_row_' + (idx + 1)
      const status = col(row, ['status']) || 'To Do'
      const list = ensureList(status)

      const memberSourceIds: string[] = []
      for (const person of splitList(col(row, ['assignees', 'assignee']))) {
        const mid = ensureMember(person)
        if (mid && !memberSourceIds.includes(mid)) memberSourceIds.push(mid)
      }

      const labelIds: string[] = []
      for (const tag of splitList(col(row, ['tags']))) {
        const lid = ensureLabel(tag)
        if (!labelIds.includes(lid)) labelIds.push(lid)
      }
      const priority = col(row, ['priority'])
      if (priority) {
        const lid = ensureLabel(priority, PRIORITY_COLORS[priority.toLowerCase()])
        if (!labelIds.includes(lid)) labelIds.push(lid)
      }

      const customValues: Record<string, CustomFieldValue> = {}
      for (const h of customHeaders) {
        const raw = row[h] ?? ''
        if (!raw.trim()) continue
        const cf = cfByHeader.get(h)!
        customValues[cf.sourceId] = coerceCustomValue(cf.fieldType, raw)
      }

      const card: ImportBundleCard = {
        sourceId: cardId,
        name,
        desc: col(row, ['task content', 'description']).slice(0, 40000),
        listSourceId: list.sourceId,
        parentCardSourceId: null,
        pos: (idx + 1) * 1024,
        closed: false,
        start: parseClickUpDate(col(row, ['start date', 'start date text'])),
        due: parseClickUpDate(col(row, ['due date', 'due date text'])),
        dueComplete: DONE_STATUSES.has(status.trim().toLowerCase()),
        idShort: null,
        shortLink: taskId ? taskId.slice(0, 40) : null,
        memberSourceIds,
        labelSourceIds: labelIds,
        attachments: [],
        customValues,
        createdAt: parseClickUpDate(col(row, ['date created', 'date created text'])),
        updatedAt: parseClickUpDate(col(row, ['date updated', 'date updated text'])),
      }
      cards.push(card)

      if (taskId) cardByRef.set(taskId.toLowerCase(), cardId)
      if (!cardByRef.has(name.toLowerCase())) cardByRef.set(name.toLowerCase(), cardId)

      const parentRef = col(row, ['parent id', 'parent'])
      if (parentRef && parentRef.toLowerCase() !== 'null') {
        pendingParents.push({ card, parentRef })
      }

      const rawChecklist = col(row, ['checklists', 'checklist'])
      if (rawChecklist) {
        const rawItems = stripBrackets(rawChecklist)
          .split(/[;|\n]/)
          .map((s) => s.trim())
          .filter(Boolean)
        if (rawItems.length > 0) {
          checklists.push({
            sourceId: cardId + '_cl_1',
            cardSourceId: cardId,
            name: 'Checklist',
            pos: 1024,
            items: rawItems.map((text, iIdx) => {
              const checked = /^\[[xX]\]\s*/.test(text)
              const clean = text.replace(/^\[[ xX]\]\s*/, '').trim()
              return {
                sourceId: cardId + '_ci_' + (iIdx + 1),
                name: (clean || text).slice(0, 500),
                pos: (iIdx + 1) * 1024,
                checked,
              }
            }),
          })
        }
      }

      const waitingOn = splitList(col(row, ['waiting on', 'blocked by', 'dependencies']))
      const blocking = splitList(col(row, ['blocking']))
      if (waitingOn.length || blocking.length) {
        pendingDeps.push({ cardId, waitingOn, blocking })
      }
    })

    for (const { card, parentRef } of pendingParents) {
      const pid = cardByRef.get(parentRef.trim().toLowerCase())
      if (pid && pid !== card.sourceId) {
        card.parentCardSourceId = pid
      } else {
        warnings.push('Could not match Parent ID "' + parentRef + '" for "' + card.name + '".')
      }
    }

    const dependencies: ImportBundleDependency[] = []
    const seenDeps = new Set<string>()
    const addDep = (predId: string | undefined, succId: string | undefined) => {
      if (!predId || !succId || predId === succId) return
      const k = predId + '->' + succId
      if (seenDeps.has(k)) return
      seenDeps.add(k)
      dependencies.push({ predecessorSourceId: predId, successorSourceId: succId, depType: 'FS' })
    }

    for (const entry of pendingDeps) {
      for (const ref of entry.waitingOn) {
        addDep(cardByRef.get(ref.toLowerCase()), entry.cardId)
      }
      for (const ref of entry.blocking) {
        addDep(entry.cardId, cardByRef.get(ref.toLowerCase()))
      }
    }

    return {
      sourceKind: 'clickup',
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
          viewPreset: 'clickup',
          lists: [...listMap.values()],
          cards,
          labels: [...labelMap.values()],
          customFields,
          dependencies,
          checklists,
          comments: [],
        },
      ],
      members: [...memberMap.values()],
      warnings,
      unmappedFields,
    }
  },
}
