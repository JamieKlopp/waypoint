import { describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp } from './helpers'

const patch = (body: unknown): RequestInit => ({ ...json(body), method: 'PATCH' })

async function setup() {
  const t = makeApp()
  const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
  const created = await api(t.app, avery, '/api/boards', json({ title: 'Checklist UX', template: 'standard' }))
  const boardId = created.data.id as string
  const snap = await api(t.app, avery, `/api/boards/${boardId}`)
  const listId = snap.data.lists[0].id as string
  const made = await api(t.app, avery, `/api/lists/${listId}/cards`, json({
    title: 'Card with checklist',
    startAt: '2026-12-22T17:00:00.000Z',
    dueAt: '2026-12-26T23:00:00.000Z',
  }))
  const cardId = made.data.cards[0].id as string
  return { t, avery, boardId, cardId }
}

async function items(t: ReturnType<typeof makeApp>, cookie: string, cardId: string, checklistId: string) {
  const detail = await api(t.app, cookie, `/api/cards/${cardId}`)
  const cl = detail.data.checklists.find((c: { id: string }) => c.id === checklistId)
  return cl ? (cl.items as Array<{ id: string; text: string; checked: boolean; assigneeId: string | null }>) : null
}

describe('checklist undo / restore', () => {
  it('restores a deleted checklist item with its text, checked state, owner, id and position', async () => {
    const { t, avery, cardId } = await setup()
    try {
      const me = (await api(t.app, avery, '/api/session')).data.me.id as string
      const cl = await api(t.app, avery, `/api/cards/${cardId}/checklists`, json({ title: 'Steps' }))
      const checklistId = cl.data.id as string
      const ids: string[] = []
      for (const text of ['One', 'Two', 'Three', 'Four']) {
        ids.push((await api(t.app, avery, `/api/checklists/${checklistId}/items`, json({ text }))).data.id)
      }
      await api(t.app, avery, `/api/check-items/${ids[1]}`, patch({ checked: true, assigneeId: me }))

      const del = await api(t.app, avery, `/api/check-items/${ids[1]}`, { method: 'DELETE' })
      expect(del.status).toBe(200)
      expect(del.data.snapshot.id).toBe(ids[1])
      expect(del.data.snapshot.checked).toBe(true)
      expect(del.data.snapshot.assigneeId).toBe(me)
      expect((await items(t, avery, cardId, checklistId))!.map((i) => i.text)).toEqual(['One', 'Three', 'Four'])

      const restored = await api(t.app, avery, `/api/checklists/${checklistId}/items/restore`, json({ snapshot: del.data.snapshot }))
      expect(restored.status).toBe(201)
      const after = (await items(t, avery, cardId, checklistId))!
      expect(after.map((i) => i.text)).toEqual(['One', 'Two', 'Three', 'Four'])
      expect(after[1].id).toBe(ids[1])
      expect(after[1].checked).toBe(true)
      expect(after[1].assigneeId).toBe(me)

      const again = await api(t.app, avery, `/api/checklists/${checklistId}/items/restore`, json({ snapshot: del.data.snapshot }))
      expect(again.status).toBe(409)

      const row = t.ctx.db.get<{ text: string; checked: number }>('SELECT text, checked FROM check_items WHERE id = ?', [ids[1]])
      expect(row?.text).toBe('Two')
      expect(row?.checked).toBe(1)
    } finally {
      t.cleanup()
    }
  })

  it('supports undoing several consecutive deletions in last-in-first-out order', async () => {
    const { t, avery, cardId } = await setup()
    try {
      const cl = await api(t.app, avery, `/api/cards/${cardId}/checklists`, json({ title: 'Steps' }))
      const checklistId = cl.data.id as string
      const ids: string[] = []
      for (const text of ['A', 'B', 'C']) {
        ids.push((await api(t.app, avery, `/api/checklists/${checklistId}/items`, json({ text }))).data.id)
      }
      const dB = await api(t.app, avery, `/api/check-items/${ids[1]}`, { method: 'DELETE' })
      const dC = await api(t.app, avery, `/api/check-items/${ids[2]}`, { method: 'DELETE' })
      expect((await items(t, avery, cardId, checklistId))!.map((i) => i.text)).toEqual(['A'])
      await api(t.app, avery, `/api/checklists/${checklistId}/items/restore`, json({ snapshot: dC.data.snapshot }))
      expect((await items(t, avery, cardId, checklistId))!.map((i) => i.text)).toEqual(['A', 'C'])
      await api(t.app, avery, `/api/checklists/${checklistId}/items/restore`, json({ snapshot: dB.data.snapshot }))
      expect((await items(t, avery, cardId, checklistId))!.map((i) => i.text)).toEqual(['A', 'B', 'C'])
    } finally {
      t.cleanup()
    }
  })

  it('restores a deleted checklist with all its items, and keeps card-level dates unchanged', async () => {
    const { t, avery, boardId, cardId } = await setup()
    try {
      const first = await api(t.app, avery, `/api/cards/${cardId}/checklists`, json({ title: 'First' }))
      const second = await api(t.app, avery, `/api/cards/${cardId}/checklists`, json({ title: 'Second' }))
      const a = (await api(t.app, avery, `/api/checklists/${first.data.id}/items`, json({ text: 'Alpha' }))).data.id
      await api(t.app, avery, `/api/checklists/${first.data.id}/items`, json({ text: 'Beta' }))
      await api(t.app, avery, `/api/check-items/${a}`, patch({ checked: true }))

      const del = await api(t.app, avery, `/api/checklists/${first.data.id}`, { method: 'DELETE' })
      expect(del.status).toBe(200)
      expect(del.data.snapshot.items.length).toBe(2)
      let detail = await api(t.app, avery, `/api/cards/${cardId}`)
      expect(detail.data.checklists.map((c: { title: string }) => c.title)).toEqual(['Second'])

      const restored = await api(t.app, avery, `/api/cards/${cardId}/checklists/restore`, json({ snapshot: del.data.snapshot }))
      expect(restored.status).toBe(201)
      detail = await api(t.app, avery, `/api/cards/${cardId}`)
      expect(detail.data.checklists.map((c: { id: string }) => c.id)).toEqual([first.data.id, second.data.id])
      expect(detail.data.checklists[0].items.map((i: { text: string }) => i.text)).toEqual(['Alpha', 'Beta'])
      expect(detail.data.checklists[0].items[0].checked).toBe(true)
      expect(detail.data.checklists[0].items[0].id).toBe(a)

      expect(detail.data.startAt).toBe('2026-12-22T17:00:00.000Z')
      expect(detail.data.dueAt).toBe('2026-12-26T23:00:00.000Z')
      const snap = await api(t.app, avery, `/api/boards/${boardId}`)
      const card = snap.data.cards.find((c: { id: string }) => c.id === cardId)
      expect(card.startAt).toBe('2026-12-22T17:00:00.000Z')
      expect(card.dueAt).toBe('2026-12-26T23:00:00.000Z')

      const upd = await api(t.app, avery, `/api/cards/${cardId}`, patch({ dueAt: '2026-12-30T23:00:00.000Z' }))
      expect(upd.status).toBe(200)
      detail = await api(t.app, avery, `/api/cards/${cardId}`)
      expect(detail.data.dueAt).toBe('2026-12-30T23:00:00.000Z')
      expect(detail.data.startAt).toBe('2026-12-22T17:00:00.000Z')
    } finally {
      t.cleanup()
    }
  })

  it('keeps the checklist date columns in the schema (no data dropped)', async () => {
    const { t } = await setup()
    try {
      const cols = t.ctx.db.all<{ name: string }>('PRAGMA table_info(check_items)').map((c) => c.name)
      expect(cols).toContain('start_at')
      expect(cols).toContain('due_at')
    } finally {
      t.cleanup()
    }
  })
})
