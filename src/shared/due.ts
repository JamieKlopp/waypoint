export type DueState = 'none' | 'complete' | 'overdue' | 'soon' | 'later'

export const DUE_SOON_MS = 24 * 60 * 60 * 1000

export function dueState(
  dueAt: string | null | undefined,
  complete: boolean,
  now: number = Date.now(),
  soonMs: number = DUE_SOON_MS,
): DueState {
  if (!dueAt) return 'none'
  if (complete) return 'complete'
  const t = Date.parse(dueAt)
  if (Number.isNaN(t)) return 'none'
  if (t < now) return 'overdue'
  if (t - now <= soonMs) return 'soon'
  return 'later'
}
