import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Ctx } from '../context'
import { HttpError } from '../util/errors'

/** Office documents that LibreOffice can turn into a PDF for the document viewer. */
const OFFICE_EXT = new Set([
  'docx', 'doc', 'odt', 'rtf',
  'xlsx', 'xls', 'ods',
  'pptx', 'ppt', 'odp',
])
const OFFICE_MIME = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.oasis.opendocument.text',
  'application/rtf',
  'text/rtf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.presentation',
])

const MAX_BYTES = 100 * 1024 * 1024
const CONVERT_TIMEOUT_MS = 60_000

function extOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/)
  return m ? m[1] : ''
}

export function isOfficeDocument(mime: string | null, name: string): boolean {
  const ext = extOf(name)
  if (OFFICE_EXT.has(ext)) return true
  if (ext) return false
  const m = (mime || '').split(';')[0].trim().toLowerCase()
  return OFFICE_MIME.has(m)
}

export function officeExt(mime: string | null, name: string): string {
  const ext = extOf(name)
  if (OFFICE_EXT.has(ext)) return ext
  const m = (mime || '').split(';')[0].trim().toLowerCase()
  if (m.includes('wordprocessingml') || m === 'application/msword') return 'docx'
  if (m.includes('spreadsheetml') || m === 'application/vnd.ms-excel') return 'xlsx'
  if (m.includes('presentationml') || m === 'application/vnd.ms-powerpoint') return 'pptx'
  if (m.includes('opendocument.text')) return 'odt'
  if (m.includes('opendocument.spreadsheet')) return 'ods'
  if (m.includes('opendocument.presentation')) return 'odp'
  if (m.includes('rtf')) return 'rtf'
  return 'docx'
}

let queue: Promise<unknown> = Promise.resolve()
const inflight = new Map<string, Promise<string>>()

function runLibreOffice(args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('soffice', args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => {
      if (err.length < 4000) err += String(d)
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('conversion timed out'))
    }, CONVERT_TIMEOUT_MS)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error('conversion failed (' + code + ') ' + err.slice(0, 300)))
    })
  })
}

const PROFILE_XCU = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>
`

async function convert(source: string, ext: string, dest: string): Promise<void> {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'rw-office-'))
  try {
    const profile = path.join(work, 'profile')
    await fsp.mkdir(path.join(profile, 'user'), { recursive: true })
    await fsp.writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), PROFILE_XCU)
    const input = path.join(work, 'input.' + ext)
    await fsp.copyFile(source, input)
    const out = path.join(work, 'out')
    await fsp.mkdir(out)
    await runLibreOffice(
      [
        '-env:UserInstallation=file://' + profile,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        '--convert-to',
        'pdf',
        '--outdir',
        out,
        input,
      ],
      {
        ...process.env,
        HOME: work,
        http_proxy: 'http://127.0.0.1:9',
        https_proxy: 'http://127.0.0.1:9',
        HTTP_PROXY: 'http://127.0.0.1:9',
        HTTPS_PROXY: 'http://127.0.0.1:9',
        no_proxy: '',
      },
    )
    const pdf = path.join(out, 'input.pdf')
    const stat = await fsp.stat(pdf).catch(() => null)
    if (!stat || !stat.isFile() || stat.size < 5) throw new Error('no pdf produced')
    const head = Buffer.alloc(5)
    const fh = await fsp.open(pdf, 'r')
    try {
      await fh.read(head, 0, 5, 0)
    } finally {
      await fh.close()
    }
    if (head.toString('latin1') !== '%PDF-') throw new Error('output is not a pdf')
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    const tmp = dest + '.' + process.pid + '.tmp'
    await fsp.copyFile(pdf, tmp)
    await fsp.rename(tmp, dest)
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Returns the path of a cached PDF rendering of an office attachment, converting it on first use.
 * The cache lives beside the uploads, keyed by the attachment's storage key, so it is never served directly.
 */
export async function officePdf(ctx: Ctx, storageKey: string, sourcePath: string, mime: string | null, name: string): Promise<string> {
  const safe = storageKey.replace(/[^a-zA-Z0-9._/-]/g, '_')
  if (safe.includes('..')) throw new HttpError(404, 'not_found', 'File')
  const cacheDir = path.join(ctx.config.dataDir, 'previews')
  const dest = path.join(cacheDir, safe + '.pdf')
  try {
    const st = await fsp.stat(dest)
    if (st.isFile() && st.size > 0) return dest
  } catch {
    /* not cached yet */
  }
  const src = await fsp.stat(sourcePath)
  if (src.size > MAX_BYTES) throw new HttpError(413, 'too_large', 'This document is too large to preview')
  const existing = inflight.get(dest)
  if (existing) return existing
  const job = queue.then(() => convert(sourcePath, officeExt(mime, name), dest)).then(
    () => dest,
    (err) => {
      console.error('office preview failed', err instanceof Error ? err.message : err)
      throw new HttpError(422, 'preview_failed', 'This document could not be converted for preview')
    },
  )
  queue = job.catch(() => undefined)
  inflight.set(dest, job)
  try {
    return await job
  } finally {
    inflight.delete(dest)
  }
}

export function previewsDirExists(ctx: Ctx): boolean {
  return fs.existsSync(path.join(ctx.config.dataDir, 'previews'))
}
