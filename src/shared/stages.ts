import type { StageKey } from './types'

export interface StageDef {
  key: StageKey
  title: string
}

/** The stage pipeline most program boards share, in board order. */
export const STANDARD_STAGES: readonly string[] = [
  'Assumptions and Requirements',
  'Collateral',
  'To Do',
  'WIP',
  'Ready for Review',
  'Done',
]

export const OPTIONAL_STAGES: readonly string[] = ['Sidelined']

export const STAGE_DEFS: readonly StageDef[] = [
  { key: 'assumptions', title: 'Assumptions and Requirements' },
  { key: 'collateral', title: 'Collateral' },
  { key: 'waiting', title: 'Waiting' },
  { key: 'todo', title: 'To Do' },
  { key: 'wip', title: 'WIP' },
  { key: 'review', title: 'Ready for Review' },
  { key: 'done', title: 'Done' },
  { key: 'sidelined', title: 'Sidelined' },
]

const ALIASES: Record<string, StageKey> = {
  'assumptions and requirements': 'assumptions',
  'assumptions & requirements': 'assumptions',
  assumptions: 'assumptions',
  requirements: 'assumptions',
  collateral: 'collateral',
  colleteral: 'collateral',
  colateral: 'collateral',
  waiting: 'waiting',
  'waiting for others': 'waiting',
  'waiting for other s action': 'waiting',
  'waiting for others action': 'waiting',
  blocked: 'waiting',
  'to do': 'todo',
  todo: 'todo',
  'to-do': 'todo',
  backlog: 'todo',
  'up next': 'todo',
  wip: 'wip',
  doing: 'wip',
  'in progress': 'wip',
  'work in progress': 'wip',
  'work in-progress': 'wip',
  'ready for review': 'review',
  review: 'review',
  'in review': 'review',
  done: 'done',
  complete: 'done',
  completed: 'done',
  finished: 'done',
  sidelined: 'sidelined',
  parked: 'sidelined',
  'on hold': 'sidelined',
}

/** Lower-case, strip emoji and punctuation, collapse whitespace. */
export function normalizeListTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}&\- ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function stageForListTitle(title: string): StageKey | null {
  const n = normalizeListTitle(title)
  if (ALIASES[n]) return ALIASES[n]
  const compact = n.replace(/-/g, ' ').replace(/\s+/g, ' ')
  if (ALIASES[compact]) return ALIASES[compact]
  return null
}

export function stageTitle(key: StageKey | 'other'): string {
  if (key === 'other') return 'Other lists'
  return STAGE_DEFS.find((s) => s.key === key)?.title ?? key
}
