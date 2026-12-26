import { afterEach, describe, expect, it } from 'vitest'
import { activityChanges, activityFullStamp, activityLook, activitySentences, activityStamp, sentenceText } from '../src/shared/activityView'
import { api, asUser, json, makeApp, type TestApp } from './helpers'

const patch = (body: unknown): RequestInit => ({ ...json(body), method: 'PATCH' })

describe('activity timestamps', () => {
  const now = new Date(2026, 11, 24, 21, 30, 0) // Dec 24, 2026, 9:30 PM local

  it('shows only the time for entries from today', () => {
    const morning = new Date(2026, 11, 24, 8, 49).toISOString()
    const lateNight = new Date(2026, 11, 24, 0, 5).toISOString()
    expect(activityStamp(morning, now, 'en-US')).toBe('8:49 AM')
    expect(activityStamp(lateNight, now, 'en-US')).toBe('12:05 AM')
    expect(activityStamp(morning, now, 'en-US')).not.toMatch(/Dec/)
  })

  it('shows only the date for earlier days, with the year for a prior year', () => {
    const yesterday = new Date(2026, 11, 23, 20, 49).toISOString()
    const lastYear = new Date(2025, 11, 23, 20, 49).toISOString()
    expect(activityStamp(yesterday, now, 'en-US')).toBe('Dec 23')
    expect(activityStamp(lastYear, now, 'en-US')).toBe('Dec 23, 2025')
  })

  it('shows the full date and exact time in the expanded detail', () => {
    const yesterday = new Date(2026, 11, 23, 20, 49, 7).toISOString()
    const full = activityFullStamp(yesterday, 'en-US')
    expect(full).toContain('Dec 23, 2026')
    expect(full).toContain('8:49:07 PM')
    const today = activityFullStamp(new Date(2026, 11, 24, 8, 49, 3).toISOString(), 'en-US')
    expect(today).toContain('Dec 24, 2026')
    expect(today).toContain('8:49:03 AM')
  })

  it('handles bad timestamps without throwing', () => {
    expect(activityStamp('nope', now)).toBe('')
    expect(activityFullStamp('nope')).toBe('')
  })
})

describe('activity detail rows', () => {
  it('renders old rows that only have from/to keys', () => {
    const moved = activityChanges({ type: 'card_moved', data: { card: { title: 'Wing' }, fromList: { title: 'To Do' }, toList: { title: 'WIP' } } })
    expect(moved[0]).toMatchObject({ label: 'List', before: 'To Do', after: 'WIP' })
    const renamed = activityChanges({ type: 'card_renamed', data: { from: 'Old', to: 'New' } })
    expect(renamed[0]).toMatchObject({ label: 'Title', before: 'Old', after: 'New' })
    const due = activityChanges({ type: 'card_due', data: { from: null, to: '2026-12-28T20:00:00.000Z' } }, 'en-US')
    expect(due[0].label).toBe('Due date')
    expect(due[0].before).toBe('None')
    expect(due[0].after).toContain('Dec 28, 2026')
    const desc = activityChanges({ type: 'card_description', data: { card: { title: 'Wing' } } })
    expect(desc[0]).toMatchObject({ label: 'Description', value: 'Updated' })
    const checked = activityChanges({ type: 'checkitem_checked', data: { text: 'Opened', checklist: 'Checklist' } })
    expect(checked[0]).toMatchObject({ label: 'Checklist item', before: 'Unchecked', after: 'Checked' })
  })

  it('renders new rows with before/after keys and label colors', () => {
    const desc = activityChanges({ type: 'card_description', data: { before: 'Old text', after: 'New text' } })
    expect(desc[0]).toMatchObject({ label: 'Description', before: 'Old text', after: 'New text' })
    const label = activityChanges({ type: 'card_label_added', data: { label: { name: 'Urgent', color: 'red' } } })
    expect(label[0]).toMatchObject({ label: 'Label', value: 'Added Urgent', color: 'red' })
  })

  it('picks a graphic icon for each kind of action', () => {
    expect(activityLook('card_moved').icon).toBe('move')
    expect(activityLook('card_label_added').icon).toBe('label')
    expect(activityLook('checkitem_checked').icon).toBe('check')
    expect(activityLook('card_due').icon).toBe('calendar')
    expect(activityLook('attachment_added').icon).toBe('attach')
    expect(activityLook('comment_added').icon).toBe('comment')
    expect(activityLook('card_member_added').icon).toBe('user')
    expect(activityLook('card_created').icon).toBe('plus')
    expect(activityLook('checkitem_removed').icon).toBe('trash')
  })
})

describe('activity before/after metadata recording', () => {
  let t: TestApp | null = null
  afterEach(() => {
    t?.cleanup()
    t = null
  })

  it('stores before/after for edits, moves, dates, checklists, labels, assignees and attachments', async () => {
    t = makeApp()
    const avery = await asUser(t.app, t.password, 'Avery Chen', 'avery')
    const boardId = (await api(t.app, avery, '/api/boards', json({ title: 'Activity', template: 'standard' }))).data.id as string
    const snap = (await api(t.app, avery, `/api/boards/${boardId}`)).data
    const listA = snap.lists[0].id as string
    const listB = snap.lists[1].id as string
    const cardId = (await api(t.app, avery, `/api/lists/${listA}/cards`, json({ title: 'Old title' }))).data.cards[0].id as string

    await api(t.app, avery, `/api/cards/${cardId}`, patch({ title: 'New title', description: 'Hello world' }))
    await api(t.app, avery, `/api/cards/${cardId}`, patch({ dueAt: '2026-12-28T20:00:00.000Z', startAt: '2026-12-26T20:00:00.000Z' }))
    await api(t.app, avery, `/api/cards/${cardId}/move`, json({ listId: listB, index: 0 }))

    await api(t.app, avery, `/api/boards/${boardId}/labels`, json({ name: 'Urgent', color: 'red' }))
    const labels = (await api(t.app, avery, `/api/boards/${boardId}`)).data.labels as Array<{ id: string }>
    expect(labels.length).toBeGreaterThan(0)
    const labelOn = await api(t.app, avery, `/api/cards/${cardId}/labels`, json({ labelId: labels[0].id, on: true }))
    expect(labelOn.status).toBe(200)
    await api(t.app, avery, `/api/cards/${cardId}/labels`, json({ labelId: labels[0].id, on: true })) // no change, no new row

    const checklistId = (await api(t.app, avery, `/api/cards/${cardId}/checklists`, json({ title: 'Steps' }))).data.id as string
    const itemId = (await api(t.app, avery, `/api/checklists/${checklistId}/items`, json({ text: 'Do it' }))).data.id as string
    await api(t.app, avery, `/api/check-items/${itemId}`, patch({ checked: true }))
    await api(t.app, avery, `/api/check-items/${itemId}`, patch({ checked: false }))

    const form = new FormData()
    form.append('file', new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    const up = await api(t.app, avery, `/api/cards/${cardId}/attachments`, { method: 'POST', body: form })
    expect([200, 201]).toContain(up.status)

    const rows = t.ctx.db.all<{ type: string; data: string }>('SELECT type, data FROM activity WHERE card_id = ? ORDER BY id', [cardId])
    const byType = (type: string) => rows.filter((r) => r.type === type).map((r) => JSON.parse(r.data))

    expect(byType('card_renamed')[0]).toMatchObject({ from: 'Old title', to: 'New title', before: 'Old title', after: 'New title' })
    expect(byType('card_description')[0]).toMatchObject({ before: '', after: 'Hello world' })
    expect(byType('card_due')[0]).toMatchObject({ before: null, after: '2026-12-28T20:00:00.000Z' })
    expect(byType('card_start')[0]).toMatchObject({ before: null, after: '2026-12-26T20:00:00.000Z' })
    const moved = byType('card_moved')[0]
    expect(moved.before).toBe(moved.fromList.title)
    expect(moved.after).toBe(moved.toList.title)
    expect(moved.before).not.toBe(moved.after)
    expect(byType('card_label_added')).toHaveLength(1)
    expect(byType('card_label_added')[0].label.id).toBe(labels[0].id)
    expect(byType('checkitem_added')[0]).toMatchObject({ before: null, after: 'Do it' })
    expect(byType('checkitem_checked')[0]).toMatchObject({ before: 'unchecked', after: 'checked' })
    expect(byType('checkitem_unchecked')[0]).toMatchObject({ before: 'checked', after: 'unchecked' })
    expect(byType('attachment_added')[0]).toMatchObject({ name: 'notes.txt', before: null, after: 'notes.txt' })

    // The API still returns old-shaped entries unchanged alongside the new metadata.
    const feed = await api(t.app, avery, `/api/boards/${boardId}/activity`)
    expect(feed.status).toBe(200)
    expect(feed.data.entries.some((e: { type: string }) => e.type === 'card_label_added')).toBe(true)
  })
})

describe('expanded activity sentences (audit-log style)', () => {
  const text = (type: string, data: Record<string, unknown>) => activitySentences({ type, data }, 'en-US').map(sentenceText)

  it('writes before/after changes as plain sentences with the values inline', () => {
    expect(text('card_moved', { card: { title: 'Wing' }, fromList: { title: 'To Do' }, toList: { title: 'WIP' } })[0]).toBe('Changed list from To Do to WIP')
    expect(text('card_renamed', { from: 'Old', to: 'New' })[0]).toBe('Changed title from Old to New')
  })

  it('describes set and cleared dates naturally', () => {
    expect(text('card_due', { before: null, after: '2026-12-28T20:00:00.000Z' })[0]).toMatch(/^Set due date to Dec 28, 2026/)
    expect(text('card_due', { before: '2026-12-26T20:00:00.000Z', after: '2026-12-28T20:00:00.000Z' })[0]).toMatch(/^Changed due date from Dec 26, 2026.* to Dec 28, 2026/)
    expect(text('card_due', { before: '2026-12-26T20:00:00.000Z', after: null })[0]).toMatch(/^Cleared due date/)
  })

  it('describes checklist checks, labels with a color dot, and attachments', () => {
    expect(text('checkitem_checked', { text: 'Install bracket', checklist: 'Steps' })[0]).toBe('Marked checklist item Install bracket as checked')
    expect(text('checkitem_unchecked', { text: 'Install bracket' })[0]).toBe('Marked checklist item Install bracket as unchecked')
    const label = activitySentences({ type: 'card_label_added', data: { label: { name: 'Urgent', color: 'red' } } })[0]
    expect(sentenceText(label)).toBe('Added label Urgent')
    expect(label.find((p) => p.bold)).toMatchObject({ text: 'Urgent', color: 'red' })
    expect(text('attachment_added', { name: 'notes.txt' })[0]).toBe('Added attachment notes.txt')
  })

  it('marks the changed values as bold parts', () => {
    const s = activitySentences({ type: 'card_renamed', data: { from: 'Old', to: 'New' } })[0]
    expect(s.filter((p) => p.bold).map((p) => p.text)).toEqual(['Old', 'New'])
  })
})
