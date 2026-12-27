const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'per', 'the', 'to', 'via', 'with'])

const SPECIAL_CASE_WORDS: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  b2b: 'B2B',
  b2c: 'B2C',
  ci: 'CI',
  cd: 'CD',
  crm: 'CRM',
  csv: 'CSV',
  erp: 'ERP',
  hr: 'HR',
  ios: 'iOS',
  it: 'IT',
  macos: 'macOS',
  mvp: 'MVP',
  okr: 'OKR',
  okrs: 'OKRs',
  pm: 'PM',
  pmo: 'PMO',
  qa: 'QA',
  q1: 'Q1',
  q2: 'Q2',
  q3: 'Q3',
  q4: 'Q4',
  roi: 'ROI',
  saas: 'SaaS',
  sdk: 'SDK',
  seo: 'SEO',
  sla: 'SLA',
  sso: 'SSO',
  ui: 'UI',
  ux: 'UX',
  xlsx: 'XLSX',
}

/**
 * Formats an uploaded CSV/XLSX/JSON filename into a clean Title Case board title.
 * Strips directory paths, file extensions, and common export suffixes (e.g. "-Grid view"),
 * replaces underscores/hyphens with spaces, and title-cases raw lowercase or ALL-CAPS filenames
 * while preserving already well-cased titles (e.g. "iOS Launch Plan" or "Q1 Roadmap v2").
 */
export function formatImportedBoardTitle(filename: string | undefined | null, fallback = 'Imported Board'): string {
  if (!filename || typeof filename !== 'string') return fallback
  const base = filename.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/\.(csv|xlsx|xls|json)$/i, '')
    .replace(/\.[^.]+$/, '')
    .replace(/[-_\s]*grid\s+view$/i, '')
    .replace(/[-_\s]*export$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return fallback

  const hasUpper = /[A-Z]/.test(cleaned)
  const hasLower = /[a-z]/.test(cleaned)
  // Preserve already intentionally mixed-case titles
  if (hasUpper && hasLower) return cleaned.slice(0, 200)

  const words = cleaned.split(' ')
  const formatted = words
    .map((word, idx) => {
      const lower = word.toLowerCase()
      if (SPECIAL_CASE_WORDS[lower]) return SPECIAL_CASE_WORDS[lower]
      if (idx > 0 && idx < words.length - 1 && SMALL_WORDS.has(lower)) return lower
      if (/^[a-z]\d+$/i.test(lower)) return lower.toUpperCase()
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(' ')

  return (formatted || fallback).slice(0, 200)
}
