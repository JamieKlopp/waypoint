import type { BoardDefaultView, BoardViewPreset } from './types'

export interface ViewPresetLabels {
  preset: BoardViewPreset | null
  label: string
  listSingular: string
  listPlural: string
  cardSingular: string
  cardPlural: string
  addList: string
  addCard: string
  defaultView: BoardDefaultView
}

const PRESETS: Record<BoardViewPreset, ViewPresetLabels> = {
  trello: {
    preset: 'trello',
    label: 'Trello-style (Lists & Cards)',
    listSingular: 'List',
    listPlural: 'Lists',
    cardSingular: 'Card',
    cardPlural: 'Cards',
    addList: 'Add a list',
    addCard: 'Add a card',
    defaultView: 'board',
  },
  asana: {
    preset: 'asana',
    label: 'Asana-style (Sections & Tasks)',
    listSingular: 'Section',
    listPlural: 'Sections',
    cardSingular: 'Task',
    cardPlural: 'Tasks',
    addList: 'Add a section',
    addCard: 'Add a task',
    defaultView: 'board',
  },
  monday: {
    preset: 'monday',
    label: 'Monday-style (Groups & Items)',
    listSingular: 'Group',
    listPlural: 'Groups',
    cardSingular: 'Item',
    cardPlural: 'Items',
    addList: 'Add a group',
    addCard: 'Add an item',
    defaultView: 'table',
  },
}

const DEFAULT_LABELS: ViewPresetLabels = {
  preset: null,
  label: 'Woodstack Default',
  listSingular: 'List',
  listPlural: 'Lists',
  cardSingular: 'Card',
  cardPlural: 'Cards',
  addList: 'Add a list',
  addCard: 'Add a card',
  defaultView: 'board',
}

export const BOARD_DEFAULT_VIEWS: readonly BoardDefaultView[] = ['board', 'table', 'timeline', 'gantt', 'calendar']
export const BOARD_VIEW_PRESETS: readonly BoardViewPreset[] = ['trello', 'asana', 'monday']

export function isBoardDefaultView(value: unknown): value is BoardDefaultView {
  return typeof value === 'string' && (BOARD_DEFAULT_VIEWS as readonly string[]).includes(value)
}

export function isBoardViewPreset(value: unknown): value is BoardViewPreset {
  return typeof value === 'string' && (BOARD_VIEW_PRESETS as readonly string[]).includes(value)
}

export function viewPresetLabels(preset: BoardViewPreset | string | null | undefined): ViewPresetLabels {
  if (isBoardViewPreset(preset)) return PRESETS[preset]
  return DEFAULT_LABELS
}
