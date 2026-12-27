import { inflateRawSync } from 'node:zlib'
import { badRequest } from '../util/errors'

export interface XlsxSheet {
  name: string
  rows: string[][]
}

interface ZipEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  localHeaderOffset: number
}

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50

function readUint16LE(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8)
}

function readUint32LE(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
}

function extractZipFiles(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 22) throw badRequest('Invalid XLSX file (too small)')
  let eocdOffset = -1
  const minOffset = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (readUint32LE(bytes, i) === EOCD_SIG) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw badRequest('Invalid XLSX file (missing ZIP directory)')

  const entryCount = readUint16LE(bytes, eocdOffset + 10)
  const cdOffset = readUint32LE(bytes, eocdOffset + 16)
  const decoder = new TextDecoder('utf-8')
  const entries: ZipEntry[] = []

  let pos = cdOffset
  for (let i = 0; i < entryCount && pos + 46 <= bytes.length; i++) {
    if (readUint32LE(bytes, pos) !== CD_SIG) break
    const compressionMethod = readUint16LE(bytes, pos + 10)
    const compressedSize = readUint32LE(bytes, pos + 20)
    const nameLen = readUint16LE(bytes, pos + 28)
    const extraLen = readUint16LE(bytes, pos + 30)
    const commentLen = readUint16LE(bytes, pos + 32)
    const localHeaderOffset = readUint32LE(bytes, pos + 42)
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    entries.push({ name, compressionMethod, compressedSize, localHeaderOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }

  const files = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue
    const lh = entry.localHeaderOffset
    if (lh + 30 > bytes.length || readUint32LE(bytes, lh) !== LFH_SIG) continue
    const nameLen = readUint16LE(bytes, lh + 26)
    const extraLen = readUint16LE(bytes, lh + 28)
    const dataStart = lh + 30 + nameLen + extraLen
    const slice = bytes.subarray(dataStart, dataStart + entry.compressedSize)
    if (entry.compressionMethod === 0) {
      files.set(entry.name, slice)
    } else if (entry.compressionMethod === 8) {
      files.set(entry.name, inflateRawSync(slice))
    }
  }
  return files
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase()
  let idx = 0
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, idx - 1)
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1]
    const texts: string[] = []
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(inner)) !== null) {
      texts.push(unescapeXml(tm[1]))
    }
    out.push(texts.join(''))
  }
  return out
}

function parseSheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = []
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g
  let rm: RegExpExecArray | null
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowXml = rm[1]
    const cells: string[] = []
    let fallbackCol = 0
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g
    let cm: RegExpExecArray | null
    while ((cm = cellRe.exec(rowXml)) !== null) {
      const attrs = cm[1]
      const body = cm[2]
      const refMatch = /\br="([^"]+)"/.exec(attrs)
      const typeMatch = /\bt="([^"]+)"/.exec(attrs)
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : fallbackCol
      fallbackCol = colIdx + 1

      const cellType = typeMatch ? typeMatch[1] : ''
      let value = ''
      if (cellType === 'inlineStr') {
        const tParts: string[] = []
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
        let tm: RegExpExecArray | null
        while ((tm = tRe.exec(body)) !== null) tParts.push(unescapeXml(tm[1]))
        value = tParts.join('')
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)
        const raw = vMatch ? unescapeXml(vMatch[1]) : ''
        if (cellType === 's') {
          const idx = Number(raw)
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : ''
        } else if (cellType === 'b') {
          value = raw === '1' ? 'true' : 'false'
        } else {
          value = raw
        }
      }

      while (cells.length <= colIdx) cells.push('')
      cells[colIdx] = value
    }
    if (cells.length > 0) rows.push(cells)
  }
  return rows
}

/** Minimal zero-dependency OOXML .xlsx workbook reader. */
export function parseXlsx(bytes: Uint8Array): XlsxSheet[] {
  const files = extractZipFiles(bytes)
  const decoder = new TextDecoder('utf-8')
  const readText = (name: string): string | null => {
    const data = files.get(name)
    return data ? decoder.decode(data) : null
  }

  const sharedStringsXml = readText('xl/sharedStrings.xml')
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : []

  const workbookXml = readText('xl/workbook.xml')
  const relsXml = readText('xl/_rels/workbook.xml.rels')

  const relMap = new Map<string, string>()
  if (relsXml) {
    const relRe = /<Relationship\b([^>]*?)\/?>/g
    let m: RegExpExecArray | null
    while ((m = relRe.exec(relsXml)) !== null) {
      const id = /\bId="([^"]+)"/.exec(m[1])?.[1]
      const target = /\bTarget="([^"]+)"/.exec(m[1])?.[1]
      if (id && target) {
        const normalized = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : 'xl/' + target
        relMap.set(id, normalized)
      }
    }
  }

  const sheets: XlsxSheet[] = []
  if (workbookXml) {
    const sheetRe = /<sheet\b([^>]*?)\/?>/g
    let m: RegExpExecArray | null
    let idx = 1
    while ((m = sheetRe.exec(workbookXml)) !== null) {
      const name = unescapeXml(/\bname="([^"]+)"/.exec(m[1])?.[1] ?? 'Sheet' + idx)
      const relId = /\br:id="([^"]+)"/.exec(m[1])?.[1]
      const target = (relId && relMap.get(relId)) || 'xl/worksheets/sheet' + idx + '.xml'
      const xml = readText(target)
      if (xml) {
        sheets.push({ name, rows: parseSheetXml(xml, sharedStrings) })
      }
      idx++
    }
  }

  if (sheets.length === 0) {
    const sheetPaths = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()
    for (const p of sheetPaths) {
      const xml = readText(p)
      if (xml) sheets.push({ name: p.replace(/^.*\/|\.xml$/g, ''), rows: parseSheetXml(xml, sharedStrings) })
    }
  }

  if (sheets.length === 0) throw badRequest('XLSX file contains no readable worksheets')
  return sheets
}

export function isZipBuffer(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}
