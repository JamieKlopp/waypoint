import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp } from './helpers'
import { isOfficeDocument } from '../src/server/services/officePreview'

const DOCX = new URL('./fixtures/sample.docx', import.meta.url)
const HAS_SOFFICE = spawnSync('soffice', ['--version'], { stdio: 'ignore' }).status === 0

async function setup() {
  const t = makeApp()
  const cookie = await asUser(t.app, t.password, 'Avery Chen', 'avery')
  const board = await api(t.app, cookie, '/api/boards', json({ title: 'Docs', template: 'standard' }))
  const snap = await api(t.app, cookie, '/api/boards/' + board.data.id)
  const listId = snap.data.lists[0].id as string
  const card = await api(t.app, cookie, '/api/lists/' + listId + '/cards', json({ title: 'Proposal' }))
  return { t, cookie, boardId: board.data.id as string, cardId: card.data.cards[0].id as string }
}

async function attach(t: ReturnType<typeof makeApp>, cookie: string, cardId: string, name: string, type: string, body: Uint8Array | string) {
  const form = new FormData()
  form.append('file', new File([body as BlobPart], name, { type }))
  const res = await api(t.app, cookie, '/api/cards/' + cardId + '/attachments', { method: 'POST', body: form })
  expect(res.status).toBe(201)
  return res.data as { id: string; url: string }
}

describe('document viewer upgrade', () => {
  it('recognizes office documents', () => {
    expect(isOfficeDocument('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Sample Proposal.docx')).toBe(true)
    expect(isOfficeDocument(null, 'sheet.xlsx')).toBe(true)
    expect(isOfficeDocument('application/pdf', 'spec.pdf')).toBe(false)
    expect(isOfficeDocument('text/html', 'page.html')).toBe(false)
  })

  it('renders a .docx attachment as an inline PDF preview, cached, and keeps download separate', async () => {
    const { t, cookie, boardId, cardId } = await setup()
    try {
      const bytes = new Uint8Array(readFileSync(DOCX))
      const doc = await attach(t, cookie, cardId, 'Sample Proposal.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes)

      if (HAS_SOFFICE) {
        const preview = await t.app.request('/files/' + doc.id + '/preview.pdf', { headers: { cookie } })
        expect(preview.status).toBe(200)
        expect(preview.headers.get('content-type')).toBe('application/pdf')
        expect(preview.headers.get('content-disposition')).toMatch(/^inline;/)
        const pdf = Buffer.from(await preview.arrayBuffer())
        expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')

        const again = await t.app.request('/files/' + doc.id + '/preview.pdf', { headers: { cookie } })
        expect(again.status).toBe(200)
        expect(Buffer.from(await again.arrayBuffer()).length).toBe(pdf.length)
      }

      const download = await t.app.request('/' + doc.url + '?download=1', { headers: { cookie } })
      expect(download.headers.get('content-disposition')).toMatch(/^attachment;/)
      expect(Buffer.from(await download.arrayBuffer()).length).toBe(bytes.length)

      const info = await api(t.app, cookie, '/api/attachments/' + doc.id)
      expect(info.status).toBe(200)
      expect(info.data.office).toBe(true)
      expect(info.data.boardId).toBe(boardId)
      expect(info.data.cardId).toBe(cardId)
      expect(info.data.attachment.name).toBe('Sample Proposal.docx')

      const anonPreview = await t.app.request('/files/' + doc.id + '/preview.pdf')
      expect(anonPreview.status).toBe(401)
      const anonInfo = await t.app.request('/api/attachments/' + doc.id)
      expect(anonInfo.status).toBe(401)

      const pdfFile = await attach(t, cookie, cardId, 'spec.pdf', 'application/pdf', '%PDF-1.4 test')
      const notOffice = await t.app.request('/files/' + pdfFile.id + '/preview.pdf', { headers: { cookie } })
      expect(notOffice.status).toBe(404)
    } finally {
      t.cleanup()
    }
  }, 90000)

  it('serves the dedicated viewer page route as the app shell', async () => {
    const { t, cookie, cardId } = await setup()
    try {
      const doc = await attach(t, cookie, cardId, 'notes.txt', 'text/plain', 'hello')
      const page = await t.app.request('/view/attachment/' + doc.id, { headers: { cookie } })
      expect([200, 503]).toContain(page.status)
      if (page.status === 200) {
        expect(page.headers.get('content-type')).toMatch(/text\/html/)
        expect(await page.text()).toContain('id="root"')
      }
    } finally {
      t.cleanup()
    }
  })
})
