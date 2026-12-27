import type { ImportSourceKind } from '../../shared/types'
import { badRequest } from '../util/errors'
import { airtableAdapter } from './airtable'
import { asanaAdapter } from './asana'
import { clickupAdapter } from './clickup'
import { jiraAdapter } from './jira'
import { mondayAdapter } from './monday'
import { smartsheetAdapter } from './smartsheet'
import { trelloAdapter } from './trello'
import type { ImportAdapter, ImportDetectInput } from './types'

export * from './types'
export * from './commit'
export { trelloAdapter } from './trello'
export { asanaAdapter } from './asana'
export { mondayAdapter } from './monday'
export { jiraAdapter } from './jira'
export { clickupAdapter } from './clickup'
export { smartsheetAdapter, parseSmartsheetPredecessors } from './smartsheet'
export { airtableAdapter } from './airtable'

const ADAPTERS: readonly ImportAdapter[] = [
  trelloAdapter,
  jiraAdapter,
  clickupAdapter,
  smartsheetAdapter,
  asanaAdapter,
  mondayAdapter,
  airtableAdapter,
]

export function listAdapters(): readonly ImportAdapter[] {
  return ADAPTERS
}

export function getAdapter(id: string): ImportAdapter {
  const found = ADAPTERS.find((a) => a.id === id)
  if (!found) throw badRequest('Unsupported import source: ' + id)
  return found
}

export function detectAdapter(input: ImportDetectInput): ImportAdapter | null {
  for (const adapter of ADAPTERS) {
    if (adapter.detect(input)) return adapter
  }
  return null
}

export function isImportSourceKind(value: unknown): value is ImportSourceKind {
  return (
    value === 'trello' ||
    value === 'asana' ||
    value === 'monday' ||
    value === 'jira' ||
    value === 'clickup' ||
    value === 'smartsheet' ||
    value === 'airtable'
  )
}
