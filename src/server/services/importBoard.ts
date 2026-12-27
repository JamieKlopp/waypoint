import { forbidden } from '../util/errors'
import type { Ctx } from '../context'
import type { ImportPreview, ImportResult, Visibility } from '../../shared/types'
import { commitBundleSync, previewBundle } from '../importers/commit'
import { normalizeSingleTrelloBoard } from '../importers/trello'
import type { ImportBundleMember, WaypointImportBundle } from '../importers/types'
import type { Actor } from './rows'

export interface ParsedExport {
  bundle: WaypointImportBundle
}

export function parseBoardExport(value: unknown): ParsedExport {
  const membersById = new Map<string, ImportBundleMember>()
  const warnings: string[] = []
  const board = normalizeSingleTrelloBoard(value, membersById, warnings, { legacyCustomFieldsNotice: true })
  return {
    bundle: {
      sourceKind: 'trello',
      mode: 'file',
      boards: [board],
      members: [...membersById.values()],
      warnings,
      unmappedFields: [],
    },
  }
}

export function previewBoardExport(ctx: Ctx, actor: Actor, parsed: ParsedExport): ImportPreview {
  const v2 = previewBundle(ctx, actor, parsed.bundle)
  const board = v2.boards[0]
  const rawBoard = parsed.bundle.boards[0]
  return {
    boardName: board.boardName,
    sourceId: board.sourceId,
    lists: board.lists,
    archivedLists: board.archivedLists,
    cards: board.cards,
    archivedCards: board.archivedCards,
    checklists: board.checklists,
    checkItems: board.checkItems,
    comments: board.comments,
    attachments: board.attachments,
    labels: board.labels,
    usedLabels: new Set(rawBoard.cards.flatMap((c) => c.labelSourceIds)).size,
    members: v2.members.map((m) => ({
      sourceId: m.sourceId,
      username: m.username,
      fullName: m.fullName,
      suggestedMemberId: m.suggestedMemberId,
      isBoardAdmin: m.isBoardAdmin,
    })),
    previouslyImported: board.previouslyImported,
    suggestedVisibility: board.suggestedVisibility,
    warnings: v2.warnings,
  }
}

export interface ImportOptions {
  title?: string
  visibility?: Visibility
  members?: Record<string, string>
}

export function importBoardExport(ctx: Ctx, actor: Actor, parsed: ParsedExport, options: ImportOptions = {}): ImportResult {
  if (actor.member.role === 'observer' || actor.member.role === 'viewer') throw forbidden('Read-only viewers cannot import boards')
  const result = commitBundleSync(ctx, actor, parsed.bundle, {
    title: options.title,
    visibility: options.visibility,
    members: options.members,
  })
  const first = result.boards[0]
  return {
    boardId: first.boardId,
    title: first.title,
    counts: {
      lists: result.counts.lists,
      cards: result.counts.cards,
      checklists: result.counts.checklists,
      checkItems: result.counts.checkItems,
      comments: result.counts.comments,
      attachments: result.counts.attachments,
      labels: result.counts.labels,
      membersCreated: result.counts.membersCreated,
      activity: result.counts.activity,
    },
    warnings: result.warnings,
  }
}
