import type { ImportSourceKind } from '../../shared/types'
import { badRequest } from '../util/errors'
import { asanaAdapter } from './asana'
import { mondayAdapter } from './monday'
import { trelloAdapter } from './trello'
import type { ImportAdapter, ImportDetectInput } from './types'

export * from './types'
export * from './commit'
export { trelloAdapter } from './trello'
export { asanaAdapter } from './asana'
export { mondayAdapter } from './monday'

const ADAPTERS: readonly ImportAdapter[] = [trelloAdapter, asanaAdapter, mondayAdapter]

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
  return value === 'trello' || value === 'asana' || value === 'monday'
}
