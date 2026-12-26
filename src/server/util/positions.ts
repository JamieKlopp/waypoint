export const POSITION_GAP = 1024
const MIN_GAP = 1e-6

/**
 * Returns a position that sorts at `index` among `ordered` positions (which must
 * already exclude the item being placed). Returns null when the neighbours are too
 * close and the caller should renumber the whole sequence first.
 */
export function positionAt(ordered: number[], index: number): number | null {
  const i = Math.max(0, Math.min(index, ordered.length))
  if (ordered.length === 0) return POSITION_GAP
  if (i === 0) return ordered[0] - POSITION_GAP
  if (i === ordered.length) return ordered[ordered.length - 1] + POSITION_GAP
  const before = ordered[i - 1]
  const after = ordered[i]
  if (after - before < MIN_GAP) return null
  return (before + after) / 2
}

export function evenPositions(count: number): number[] {
  return Array.from({ length: count }, (_, i) => (i + 1) * POSITION_GAP)
}
