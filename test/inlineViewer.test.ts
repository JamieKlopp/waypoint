import { describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp } from './helpers'

async function setup() {
  const t = makeApp()
  const cookie = await asUser(t.app, t.password, 'Avery Chen', 'avery')
  const board = await api(t.app, cookie, '/api/boards', json({ title: 'Viewer', template: 'standard' }))
  const snap = await api(t.app, cookie, `/api/boards/${board.data.id}`)
  const listId = snap.data.lists[0].id as string
  const card = await api(t.app, cookie, `/api/lists/${listId}/cards`, json({ title: 'Docs' }))
  return { t, cookie, cardId: card.data.cards[0].id as string }
}

async function attach(t: ReturnType<typeof makeApp>, cookie: string, cardId: string, name: string, type: string, body: string) {
  const form = new FormData()
  form.append('file', new File([body], name, { type }))
  const res = await api(t.app, cookie, `/api/cards/${cardId}/attachments`, { method: 'POST', body: form })
  expect(res.status).toBe(201)
  return res.data as { id: string; url: string }
}

describe('inline attachment viewer', () => {
  it('serves previewable files inline on request and still supports download', async () => {
    const { t, cookie, cardId } = await setup()
    try {
      const pdf = await attach(t, cookie, cardId, 'spec.pdf', 'application/pdf', '%PDF-1.4 viewer test')
      const csv = await attach(t, cookie, cardId, 'parts.csv', 'text/csv', 'part,qty\nbolt,4\n')
      const doc = await attach(t, cookie, cardId, 'notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'PK docx')

      const pdfInline = await t.app.request(`/${pdf.url}?inline=1`, { headers: { cookie } })
      expect(pdfInline.status).toBe(200)
      expect(pdfInline.headers.get('content-type')).toBe('application/pdf')
      expect(pdfInline.headers.get('content-disposition')).toMatch(/^inline;/)

      const csvDefault = await t.app.request(`/${csv.url}`, { headers: { cookie } })
      expect(csvDefault.headers.get('content-disposition')).toMatch(/^attachment;/)
      const csvInline = await t.app.request(`/${csv.url}?inline=1`, { headers: { cookie } })
      expect(csvInline.status).toBe(200)
      expect(csvInline.headers.get('content-type')).toMatch(/^text\/plain/)
      expect(csvInline.headers.get('content-disposition')).toMatch(/^inline;/)
      expect(await csvInline.text()).toContain('bolt,4')

      const csvDownload = await t.app.request(`/${csv.url}?inline=1&download=1`, { headers: { cookie } })
      expect(csvDownload.headers.get('content-disposition')).toMatch(/^attachment;/)

      const docInline = await t.app.request(`/${doc.url}?inline=1`, { headers: { cookie } })
      expect(docInline.headers.get('content-disposition')).toMatch(/^attachment;/)

      const ranged = await t.app.request(`/${pdf.url}?inline=1`, { headers: { cookie, range: 'bytes=0-3' } })
      expect(ranged.status).toBe(206)
      expect(await ranged.text()).toBe('%PDF')

      const page = await t.app.request('/')
      const csp = page.headers.get('content-security-policy') || ''
      expect(csp).toContain("frame-src 'self' https://miro.com")
      expect(csp).toContain("frame-ancestors 'self'")
    } finally {
      t.cleanup()
    }
  })
})
