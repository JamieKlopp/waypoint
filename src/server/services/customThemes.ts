import type { Ctx } from '../context'
import type { CustomTheme, ThemeTokens } from '../../shared/customTheme'
import {
  CUSTOM_THEME_PREFIX,
  THEME_PRESET_TOKENS,
  cleanThemeName,
  customThemeId,
  isCustomThemeKey,
  validateThemeTokens,
} from '../../shared/customTheme'
import { newId } from '../util/ids'
import { badRequest, forbidden, notFound } from '../util/errors'
import type { Actor } from './rows'

interface CustomThemeRow {
  id: string
  name: string
  tokens_json: string
  created_by: string | null
  created_at: string
  updated_at: string
}

function toDto(row: CustomThemeRow): CustomTheme {
  let tokens: ThemeTokens
  try {
    const checked = validateThemeTokens(JSON.parse(row.tokens_json))
    tokens = 'tokens' in checked ? checked.tokens : THEME_PRESET_TOKENS.default
  } catch {
    tokens = THEME_PRESET_TOKENS.default
  }
  return {
    id: row.id,
    key: CUSTOM_THEME_PREFIX + row.id,
    name: row.name,
    tokens,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function listCustomThemes(ctx: Ctx): CustomTheme[] {
  return ctx.db.all<CustomThemeRow>('SELECT * FROM custom_themes ORDER BY name COLLATE NOCASE, created_at').map(toDto)
}

export function getCustomTheme(ctx: Ctx, id: string): CustomTheme | null {
  const row = ctx.db.get<CustomThemeRow>('SELECT * FROM custom_themes WHERE id = ?', [id])
  return row ? toDto(row) : null
}

/** The saved custom theme a board uses, or null when the board uses a built-in theme (or the custom theme is gone). */
export function customThemeForBoard(ctx: Ctx, theme: string | null | undefined): CustomTheme | null {
  if (!isCustomThemeKey(theme)) return null
  return getCustomTheme(ctx, customThemeId(theme))
}

function requireDesigner(actor: Actor) {
  if (actor.member.role === 'observer') throw forbidden('Workspace observers can view themes but not change them')
}

function requireName(raw: unknown): string {
  const name = cleanThemeName(raw)
  if (!name) throw badRequest('A theme name is required (up to 60 characters)')
  return name
}

function requireTokens(raw: unknown): ThemeTokens {
  const checked = validateThemeTokens(raw)
  if ('error' in checked) throw badRequest(checked.error)
  return checked.tokens
}

function boardsUsing(ctx: Ctx, key: string): string[] {
  return ctx.db.all<{ id: string }>('SELECT id FROM boards WHERE theme = ?', [key]).map((r) => r.id)
}

function publishBoards(ctx: Ctx, actor: Actor, boardIds: string[]) {
  for (const boardId of boardIds) ctx.bus.publish({ type: 'board', boardId, clientId: actor.clientId ?? null })
  ctx.bus.publish({ type: 'boards', clientId: actor.clientId ?? null })
}

export function createCustomTheme(ctx: Ctx, actor: Actor, input: { name: unknown; tokens: unknown }): CustomTheme {
  requireDesigner(actor)
  const name = requireName(input.name)
  const tokens = requireTokens(input.tokens)
  const id = newId('th')
  const at = ctx.now().toISOString()
  ctx.db.run(
    'INSERT INTO custom_themes (id, name, tokens_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, name, JSON.stringify(tokens), actor.member.id, at, at],
  )
  ctx.bus.publish({ type: 'boards', clientId: actor.clientId ?? null })
  return getCustomTheme(ctx, id)!
}

export function updateCustomTheme(
  ctx: Ctx,
  actor: Actor,
  id: string,
  input: { name?: unknown; tokens?: unknown },
): CustomTheme {
  requireDesigner(actor)
  const existing = getCustomTheme(ctx, id)
  if (!existing) throw notFound('Theme')
  if (input.name === undefined && input.tokens === undefined) throw badRequest('Nothing to update')
  const name = input.name === undefined ? existing.name : requireName(input.name)
  const tokens = input.tokens === undefined ? existing.tokens : requireTokens(input.tokens)
  const at = ctx.now().toISOString()
  ctx.db.tx(() => {
    ctx.db.run('UPDATE custom_themes SET name = ?, tokens_json = ?, updated_at = ? WHERE id = ?', [
      name,
      JSON.stringify(tokens),
      at,
      id,
    ])
    // Boards showing this theme repaint to the new board background unless they have their own image.
    if (input.tokens !== undefined && existing.tokens.bg !== tokens.bg) {
      ctx.db.run(
        'UPDATE boards SET background_color = ? WHERE theme = ? AND background_key IS NULL AND lower(background_color) = ?',
        [tokens.bg, existing.key, existing.tokens.bg],
      )
    }
  })
  publishBoards(ctx, actor, boardsUsing(ctx, existing.key))
  return getCustomTheme(ctx, id)!
}

/** Deletes a custom theme. Boards using it go back to the default theme, and its painted background is cleared. */
export function deleteCustomTheme(ctx: Ctx, actor: Actor, id: string): { ok: true; resetBoardIds: string[] } {
  requireDesigner(actor)
  const existing = getCustomTheme(ctx, id)
  if (!existing) throw notFound('Theme')
  const affected = boardsUsing(ctx, existing.key)
  const at = ctx.now().toISOString()
  ctx.db.tx(() => {
    ctx.db.run(
      "UPDATE boards SET background_color = NULL, updated_at = ? WHERE theme = ? AND background_key IS NULL AND lower(background_color) = ?",
      [at, existing.key, existing.tokens.bg],
    )
    ctx.db.run("UPDATE boards SET theme = 'default', updated_at = ? WHERE theme = ?", [at, existing.key])
    ctx.db.run('DELETE FROM custom_themes WHERE id = ?', [id])
  })
  publishBoards(ctx, actor, affected)
  return { ok: true, resetBoardIds: affected }
}

/** Canvas color a custom theme paints on a board, or undefined when the key is not an existing custom theme. */
export function customThemeCanvas(ctx: Ctx, theme: string): string | undefined {
  if (!isCustomThemeKey(theme)) return undefined
  const found = getCustomTheme(ctx, customThemeId(theme))
  if (!found) throw badRequest('That custom theme does not exist')
  return found.tokens.bg
}

/** True when a board background color was painted by the custom theme the board currently uses. */
export function isCustomThemeCanvas(ctx: Ctx, theme: string | null | undefined, color: string | null): boolean {
  if (!color) return false
  const current = customThemeForBoard(ctx, theme)
  return !!current && current.tokens.bg === color.toLowerCase()
}
