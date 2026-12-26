import type { Ctx } from '../context'

/** Removes stored files that no attachment row references any more (copies share files). */
export async function purgeOrphanFiles(ctx: Ctx, keys: Array<string | null | undefined>): Promise<number> {
  let removed = 0
  for (const key of new Set(keys.filter((k): k is string => !!k))) {
    const used = ctx.db.get(
      `SELECT 1 AS x FROM attachments WHERE storage_key = ? OR thumb_key = ?
       UNION ALL SELECT 1 FROM boards WHERE background_key = ? LIMIT 1`,
      [key, key, key],
    )
    if (!used) {
      await ctx.storage.remove(key)
      removed++
    }
  }
  return removed
}
