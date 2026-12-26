/**
 * Usernames are lower-case letters, digits, dot, dash and underscore.
 * A mention must start at the beginning of the text or after a non-word character,
 * so e-mail addresses like a@b.com are not treated as mentions.
 */
export const MENTION_RE = /(^|[^\p{L}\p{N}_@.])@([a-z0-9][a-z0-9._-]{0,38}[a-z0-9]|[a-z0-9])/giu

export function extractMentions(text: string): string[] {
  const found = new Set<string>()
  if (!text) return []
  MENTION_RE.lastIndex = 0
  for (const m of text.matchAll(MENTION_RE)) {
    found.add(m[2].toLowerCase())
  }
  return [...found]
}

export function normalizeUsername(raw: string): string {
  let s = raw.trim()
  const backslash = s.lastIndexOf('\\')
  if (backslash >= 0) s = s.slice(backslash + 1)
  const at = s.indexOf('@')
  if (at > 0) s = s.slice(0, at)
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 40)
}

export function initialsFor(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/**
 * Default @tag for a new person: their name as lowercase ASCII letters only
 * ("Avery Chen" -> "averychen"), with no dots, spaces or numbers.
 */
export function defaultHandleFor(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '')
    .slice(0, 32)
}

/** Tags a person may choose: lowercase letters, optionally ending in digits (used for collision suffixes). */
export const PROFILE_HANDLE_RE = /^[a-z]{1,32}[0-9]{0,4}$/
