import type { CustomFieldType } from '../../shared/types'

/** RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, embedded newlines, and UTF-8 BOM. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < text.length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        field += ch
        i++
      }
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i++
      continue
    }
    if (ch === ',') {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (ch === '\r') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      i += text[i + 1] === '\n' ? 2 : 1
      continue
    }
    if (ch === '\n') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      i++
      continue
    }
    field += ch
    i++
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
    rows.pop()
  }
  return rows
}

export function parseCsvRecords(input: string): { headers: string[]; rows: Record<string, string>[] } {
  const matrix = parseCsv(input)
  if (matrix.length === 0) return { headers: [], rows: [] }
  const headers = matrix[0].map((h) => h.trim())
  const rows: Record<string, string>[] = []
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r]
    if (line.every((c) => c.trim() === '')) continue
    const rec: Record<string, string> = {}
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c]
      if (!key) continue
      rec[key] = (line[c] ?? '').trim()
    }
    rows.push(rec)
  }
  return { headers: headers.filter(Boolean), rows }
}

export function parseFlexibleDate(raw: string | null | undefined): string | null {
  if (!raw) return null
  const s = raw.trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(s + 'T12:00:00.000Z')
    return Number.isNaN(t) ? null : new Date(t).toISOString()
  }
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export function inferCustomFieldType(values: string[]): { fieldType: CustomFieldType; options: string[] } {
  const nonEmpty = values.map((v) => v.trim()).filter(Boolean)
  if (nonEmpty.length === 0) return { fieldType: 'text', options: [] }

  const allUrl = nonEmpty.every((v) => /^https?:\/\//i.test(v))
  if (allUrl) return { fieldType: 'url', options: [] }

  const allBool = nonEmpty.every((v) => ['true', 'false', 'yes', 'no', 'checked', 'unchecked', 'x', '0', '1'].includes(v.toLowerCase()))
  if (allBool) return { fieldType: 'checkbox', options: [] }

  const allNum = nonEmpty.every((v) => {
    const cleaned = v.replace(/[$,%\s]/g, '').replace(/,/g, '')
    return cleaned !== '' && Number.isFinite(Number(cleaned))
  })
  if (allNum) return { fieldType: 'number', options: [] }

  const allDate = nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)))
  if (allDate) return { fieldType: 'date', options: [] }

  const unique = [...new Set(nonEmpty)]
  if (unique.length <= 12 && nonEmpty.length >= 2 && unique.every((v) => v.length <= 40)) {
    return { fieldType: 'select', options: unique }
  }
  return { fieldType: 'text', options: [] }
}
