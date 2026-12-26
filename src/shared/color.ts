/** #rrggbb, stored lowercase. Rejects shorthand and named colors. */
export function parseHex(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const text = raw.trim()
  if (!text) return null
  if (!/^#[0-9a-fA-F]{6}$/.test(text)) return null
  return text.toLowerCase()
}

/** Neutral swatches offered for board backgrounds and color covers. */
export const SURFACE_SWATCHES = [
  '#4f46e5',
  '#e0e7ff',
  '#d97706',
  '#0f766e',
  '#f6f5f2',
  '#ffffff',
  '#d6d9e0',
  '#cbd5e1',
  '#64748b',
  '#475569',
  '#334155',
  '#0f172a',
]
