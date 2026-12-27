import type { Ctx } from '../context'
import { HttpError, badRequest, notFound } from '../util/errors'
import type { Actor } from '../services/rows'
import type { ApiScope } from '../services/apiTokens'
import { createBoard, getSnapshot, listVisibleBoards } from '../services/boards'
import { createList, getListRow } from '../services/lists'
import {
  createCard,
  getCardDetail,
  getCardRow,
  moveCard,
  setCardArchived,
  setCardLabel,
  updateCard,
} from '../services/cards'
import { createDependency, deleteDependency, listDependencies } from '../services/timeline'
import { createCheckItem, createChecklist, updateCheckItem } from '../services/checklists'
import { addComment } from '../services/comments'
import { searchCards } from '../services/search'
import { listMembers, memberDto } from '../services/members'
import type { DependencyType } from '../../shared/types'

type Args = Record<string, unknown>

export interface McpToolDef {
  name: string
  title: string
  description: string
  scope: ApiScope
  inputSchema: Record<string, unknown>
  run: (ctx: Ctx, actor: Actor, args: Args) => unknown
}

const str = (description: string) => ({ type: 'string', description })
const bool = (description: string) => ({ type: 'boolean', description })
const int = (description: string) => ({ type: 'integer', description })
const dateStr = (description: string) => ({
  type: ['string', 'null'],
  description: description + ' ISO 8601 date or date-time; null clears it.',
})

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

function reqStr(args: Args, key: string, max = 5000): string {
  const v = args[key]
  if (typeof v !== 'string' || !v.trim()) throw badRequest(key + ' is required')
  return v.slice(0, max)
}

function optStr(args: Args, key: string, max = 5000): string | undefined {
  const v = args[key]
  if (v === undefined) return undefined
  if (typeof v !== 'string') throw badRequest(key + ' must be text')
  return v.slice(0, max)
}

function optNullableStr(args: Args, key: string, max = 5000): string | null | undefined {
  const v = args[key]
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  if (typeof v !== 'string') throw badRequest(key + ' must be text or null')
  return v.slice(0, max)
}

function optBool(args: Args, key: string): boolean | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'boolean') throw badRequest(key + ' must be true or false')
  return v
}

function optInt(args: Args, key: string): number | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v)) throw badRequest(key + ' must be a whole number')
  return v
}

function optStrList(args: Args, key: string): string[] | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw badRequest(key + ' must be a list of text values')
  return v as string[]
}

/** Accepts label ids or label names (case-insensitive) on the card's board. */
function resolveLabels(ctx: Ctx, boardId: string, wanted: string[]): string[] {
  const labels = ctx.db.all<{ id: string; name: string }>('SELECT id, name FROM labels WHERE board_id = ?', [boardId])
  return wanted.map((w) => {
    const hit = labels.find((l) => l.id === w) ?? labels.find((l) => l.name.toLowerCase() === w.trim().toLowerCase())
    if (!hit) throw badRequest('No label "' + w + '" on this board')
    return hit.id
  })
}

function cardDependencies(ctx: Ctx, actor: Actor, cardId: string) {
  const card = getCardRow(ctx, cardId)
  return listDependencies(ctx, actor.member, card.board_id).filter(
    (d) => d.predecessorCardId === cardId || d.successorCardId === cardId,
  )
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'list_boards',
    title: 'List boards',
    description: 'List the boards the signed-in person can see, with ids, titles, and summary counts.',
    scope: 'read',
    inputSchema: schema({ includeArchived: bool('Include archived boards (default false).') }),
    run: (ctx, actor, args) => ({
      boards: listVisibleBoards(ctx, actor.member, {
        archived: optBool(args, 'includeArchived') ? 'include' : 'exclude',
        templates: 'exclude',
      }),
    }),
  },
  {
    name: 'get_board',
    title: 'Get board',
    description: 'Get a full board snapshot: board metadata, lists, cards, labels, members, and task dependencies.',
    scope: 'read',
    inputSchema: schema({ boardId: str('Board id.') }, ['boardId']),
    run: (ctx, actor, args) => getSnapshot(ctx, actor.member, reqStr(args, 'boardId', 80)),
  },
  {
    name: 'search_cards',
    title: 'Search cards',
    description: 'Search cards by text across titles, descriptions, comments, and checklists. Optionally limit to one board.',
    scope: 'read',
    inputSchema: schema(
      {
        query: str('Search text.'),
        boardId: str('Optional board id to search within.'),
        includeArchived: bool('Include archived cards (default false).'),
        limit: int('Maximum results, 1 to 200 (default 50).'),
      },
      ['query'],
    ),
    run: (ctx, actor, args) =>
      searchCards(ctx, actor.member, {
        text: reqStr(args, 'query', 500),
        boardId: optStr(args, 'boardId', 80),
        archived: optBool(args, 'includeArchived') ? 'include' : 'exclude',
        limit: Math.min(Math.max(optInt(args, 'limit') ?? 50, 1), 200),
      }),
  },
  {
    name: 'get_card',
    title: 'Get card',
    description:
      'Get full card details: description, checklists, comments, attachments, assignees, labels, dates, progress, and dependencies.',
    scope: 'read',
    inputSchema: schema({ cardId: str('Card id.') }, ['cardId']),
    run: (ctx, actor, args) => {
      const cardId = reqStr(args, 'cardId', 80)
      const detail = getCardDetail(ctx, actor.member, cardId)
      return { ...detail, dependencies: cardDependencies(ctx, actor, cardId) }
    },
  },
  {
    name: 'list_dependencies',
    title: 'List dependencies',
    description: 'List the Timeline and Gantt task dependencies (FS, SS, FF, SF, with lag days) on a board.',
    scope: 'read',
    inputSchema: schema({ boardId: str('Board id.') }, ['boardId']),
    run: (ctx, actor, args) => ({ dependencies: listDependencies(ctx, actor.member, reqStr(args, 'boardId', 80)) }),
  },
  {
    name: 'list_members',
    title: 'List members',
    description: 'List the people in the workspace, with ids to use as assignees.',
    scope: 'read',
    inputSchema: schema({}),
    run: (ctx) => ({
      members: listMembers(ctx).map((m) => {
        const d = memberDto(m)
        return { id: d.id, username: d.username, displayName: d.displayName, role: d.role }
      }),
    }),
  },
  {
    name: 'create_board',
    title: 'Create board',
    description: 'Create a new board. template "standard" adds the default stage lists; "blank" creates no lists.',
    scope: 'write',
    inputSchema: schema(
      {
        title: str('Board title.'),
        description: str('Optional description.'),
        visibility: { type: 'string', enum: ['private', 'workspace'], description: 'Who can see the board.' },
        template: { type: 'string', enum: ['standard', 'blank'], description: 'Starting lists (default standard).' },
      },
      ['title'],
    ),
    run: (ctx, actor, args) => {
      const visibility = optStr(args, 'visibility', 20)
      if (visibility !== undefined && visibility !== 'private' && visibility !== 'workspace') {
        throw badRequest('visibility must be private or workspace')
      }
      const template = optStr(args, 'template', 20)
      if (template !== undefined && template !== 'standard' && template !== 'blank') throw badRequest('template must be standard or blank')
      return createBoard(ctx, actor, {
        title: reqStr(args, 'title', 200),
        description: optStr(args, 'description', 5000),
        visibility,
        template,
      })
    },
  },
  {
    name: 'create_list',
    title: 'Create list',
    description: 'Add a list (column) to a board.',
    scope: 'write',
    inputSchema: schema({ boardId: str('Board id.'), title: str('List title.'), index: int('Optional zero-based position.') }, [
      'boardId',
      'title',
    ]),
    run: (ctx, actor, args) =>
      createList(ctx, actor, reqStr(args, 'boardId', 80), { title: reqStr(args, 'title', 200), index: optInt(args, 'index') }),
  },
  {
    name: 'create_card',
    title: 'Create card',
    description: 'Create a card in a list, optionally with description, dates, progress, milestone flag, labels, and assignees.',
    scope: 'write',
    inputSchema: schema(
      {
        listId: str('List id to add the card to.'),
        title: str('Card title.'),
        description: str('Optional description (Markdown).'),
        startDate: dateStr('Optional start date.'),
        dueDate: dateStr('Optional due date.'),
        progress: int('Optional percent complete, 0 to 100.'),
        isMilestone: bool('Mark the card as a milestone.'),
        labels: { type: 'array', items: { type: 'string' }, description: 'Label ids or label names on the board.' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Member ids to assign.' },
        index: int('Optional zero-based position in the list.'),
      },
      ['listId', 'title'],
    ),
    run: (ctx, actor, args) => {
      const listId = reqStr(args, 'listId', 80)
      const list = getListRow(ctx, listId)
      const labels = optStrList(args, 'labels')
      const labelIds = labels ? resolveLabels(ctx, list.board_id, labels) : []
      const card = createCard(ctx, actor, listId, {
        title: reqStr(args, 'title', 500),
        description: optStr(args, 'description', 50000),
        startAt: optNullableStr(args, 'startDate', 40),
        dueAt: optNullableStr(args, 'dueDate', 40),
        memberIds: optStrList(args, 'assignees'),
        index: optInt(args, 'index'),
      })
      const progress = optInt(args, 'progress')
      const isMilestone = optBool(args, 'isMilestone')
      if (progress !== undefined || isMilestone !== undefined) {
        updateCard(ctx, actor, card.id, { percentComplete: progress, isMilestone })
      }
      for (const labelId of labelIds) setCardLabel(ctx, actor, card.id, labelId, true)
      return getCardDetail(ctx, actor.member, card.id)
    },
  },
  {
    name: 'update_card',
    title: 'Update card',
    description:
      'Update a card title, description, dates, progress, milestone flag, or archived state. Only the fields given change.',
    scope: 'write',
    inputSchema: schema(
      {
        cardId: str('Card id.'),
        title: str('New title.'),
        description: str('New description (Markdown).'),
        startDate: dateStr('Start date.'),
        dueDate: dateStr('Due date.'),
        progress: int('Percent complete, 0 to 100.'),
        isMilestone: bool('Milestone flag.'),
        archived: bool('Archive (true) or restore (false) the card.'),
      },
      ['cardId'],
    ),
    run: (ctx, actor, args) => {
      const cardId = reqStr(args, 'cardId', 80)
      getCardRow(ctx, cardId)
      updateCard(ctx, actor, cardId, {
        title: optStr(args, 'title', 500),
        description: optStr(args, 'description', 50000),
        startAt: optNullableStr(args, 'startDate', 40),
        dueAt: optNullableStr(args, 'dueDate', 40),
        percentComplete: optInt(args, 'progress'),
        isMilestone: optBool(args, 'isMilestone'),
      })
      const archived = optBool(args, 'archived')
      if (archived !== undefined) setCardArchived(ctx, actor, cardId, archived)
      return getCardDetail(ctx, actor.member, cardId)
    },
  },
  {
    name: 'move_card',
    title: 'Move card',
    description: 'Move a card to another list (or reorder it within its list). Position is zero-based; omit it to move to the bottom.',
    scope: 'write',
    inputSchema: schema(
      { cardId: str('Card id.'), targetListId: str('Destination list id.'), position: int('Optional zero-based position.') },
      ['cardId', 'targetListId'],
    ),
    run: (ctx, actor, args) => {
      const cardId = reqStr(args, 'cardId', 80)
      const listId = reqStr(args, 'targetListId', 80)
      getListRow(ctx, listId)
      const count = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM cards WHERE list_id = ? AND archived_at IS NULL AND id != ?', [
        listId,
        cardId,
      ])!.n
      const position = optInt(args, 'position')
      const index = position === undefined ? count : Math.min(Math.max(position, 0), count)
      return moveCard(ctx, actor, cardId, { listId, index })
    },
  },
  {
    name: 'archive_card',
    title: 'Archive card',
    description: 'Archive a card. Archived cards can be restored later.',
    scope: 'write',
    inputSchema: schema({ cardId: str('Card id.') }, ['cardId']),
    run: (ctx, actor, args) => setCardArchived(ctx, actor, reqStr(args, 'cardId', 80), true),
  },
  {
    name: 'add_comment',
    title: 'Add comment',
    description: 'Add a comment to a card.',
    scope: 'write',
    inputSchema: schema({ cardId: str('Card id.'), body: str('Comment text (Markdown).') }, ['cardId', 'body']),
    run: (ctx, actor, args) => addComment(ctx, actor, reqStr(args, 'cardId', 80), reqStr(args, 'body', 20000), null),
  },
  {
    name: 'add_checklist_item',
    title: 'Add checklist item',
    description:
      'Add an item to a checklist on a card. Without checklistId, the first checklist is used (one is created if the card has none).',
    scope: 'write',
    inputSchema: schema(
      { cardId: str('Card id.'), text: str('Item text.'), checklistId: str('Optional checklist id on the card.') },
      ['cardId', 'text'],
    ),
    run: (ctx, actor, args) => {
      const cardId = reqStr(args, 'cardId', 80)
      const text = reqStr(args, 'text', 1000)
      const detail = getCardDetail(ctx, actor.member, cardId)
      let checklistId = optStr(args, 'checklistId', 80)
      if (checklistId) {
        if (!detail.checklists.some((cl) => cl.id === checklistId)) throw badRequest('That checklist is not on this card')
      } else {
        checklistId = detail.checklists[0]?.id ?? createChecklist(ctx, actor, cardId, {}).id
      }
      return createCheckItem(ctx, actor, checklistId, { text })
    },
  },
  {
    name: 'toggle_checklist_item',
    title: 'Toggle checklist item',
    description: 'Check or uncheck a checklist item. Without "checked", the item is toggled.',
    scope: 'write',
    inputSchema: schema({ itemId: str('Checklist item id.'), checked: bool('Set checked state; omit to toggle.') }, ['itemId']),
    run: (ctx, actor, args) => {
      const itemId = reqStr(args, 'itemId', 80)
      const row = ctx.db.get<{ checked: number }>('SELECT checked FROM check_items WHERE id = ?', [itemId])
      if (!row) throw notFound('Checklist item')
      const checked = optBool(args, 'checked') ?? !row.checked
      return updateCheckItem(ctx, actor, itemId, { checked })
    },
  },
  {
    name: 'add_dependency',
    title: 'Add dependency',
    description: 'Link two cards on the same board with a Timeline/Gantt dependency: FS (finish-to-start, default), SS, FF, or SF.',
    scope: 'write',
    inputSchema: schema(
      {
        predecessorCardId: str('Predecessor card id.'),
        successorCardId: str('Successor card id.'),
        depType: { type: 'string', enum: ['FS', 'SS', 'FF', 'SF'], description: 'Dependency type (default FS).' },
        lagDays: int('Optional lag in days (negative for lead).'),
      },
      ['predecessorCardId', 'successorCardId'],
    ),
    run: (ctx, actor, args) => {
      const predecessorCardId = reqStr(args, 'predecessorCardId', 80)
      const successorCardId = reqStr(args, 'successorCardId', 80)
      const depType = optStr(args, 'depType', 10)
      if (depType !== undefined && !['FS', 'SS', 'FF', 'SF'].includes(depType)) throw badRequest('depType must be FS, SS, FF, or SF')
      const board = getCardRow(ctx, predecessorCardId)
      return createDependency(ctx, actor, board.board_id, {
        predecessorCardId,
        successorCardId,
        depType: depType as DependencyType | undefined,
        lagDays: optInt(args, 'lagDays'),
      })
    },
  },
  {
    name: 'remove_dependency',
    title: 'Remove dependency',
    description: 'Remove a task dependency by its id (see list_dependencies).',
    scope: 'write',
    inputSchema: schema({ dependencyId: str('Dependency id.'), boardId: str('Optional board id; inferred when omitted.') }, [
      'dependencyId',
    ]),
    run: (ctx, actor, args) => {
      const dependencyId = reqStr(args, 'dependencyId', 80)
      const row = ctx.db.get<{ board_id: string }>('SELECT board_id FROM card_dependencies WHERE id = ?', [dependencyId])
      if (!row) throw notFound('Dependency')
      const boardId = optStr(args, 'boardId', 80) ?? row.board_id
      if (boardId !== row.board_id) throw badRequest('That dependency is not on this board')
      return deleteDependency(ctx, actor, boardId, dependencyId)
    },
  },
]

export function toolDescriptors(scopes: ApiScope[] | null) {
  return MCP_TOOLS.filter((t) => !scopes || scopes.includes('write') || t.scope === 'read').map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.scope === 'read', destructiveHint: false },
  }))
}

export function errorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message
  console.error(err)
  return 'Something went wrong on the server'
}
