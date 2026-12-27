import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { api, asUser, json, makeApp, type TestApp } from './helpers'
import { parseAiPlan } from '../src/server/services/aiPlan'
import { computeBaselineSlipDays } from '../src/server/services/baselines'
import { isSafePublicWebhookUrl, parsePromptToRuleDeterministic } from '../src/server/services/rules'

let current: TestApp | null = null

afterEach(() => {
  current?.cleanup()
  current = null
})

function collectFiles(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full, ext))
    else if (entry.name.endsWith(ext)) out.push(full)
  }
  return out
}

describe('Air-gap brand assets & security docs', () => {
  it('contains zero external Google Fonts or @import URLs in brand SVGs', () => {
    const root = process.cwd()
    const svgs = [
      ...collectFiles(path.join(root, 'src/client/public/brand'), '.svg'),
      ...collectFiles(path.join(root, 'brand'), '.svg'),
    ]
    expect(svgs.length).toBeGreaterThan(0)
    for (const file of svgs) {
      const content = fs.readFileSync(file, 'utf8')
      expect(content).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com|@import\s+url/i)
    }
  })

  it('lists security@woodstack.ai in SECURITY.md', () => {
    const sec = fs.readFileSync(path.join(process.cwd(), 'SECURITY.md'), 'utf8')
    expect(sec).toContain('security@woodstack.ai')
  })
})

describe('Prompt-to-Full-Board Schema (preview, atomic apply, one-click undo)', () => {
  it('parses full board schema with lists, labels, customFields, cards, dependencies (title & index), and viewPreset', () => {
    const plan = parseAiPlan(
      JSON.stringify({
        summary: 'Q1 Launch Plan',
        viewPreset: 'smartsheet',
        defaultView: 'timeline',
        labels: [{ name: 'Launch', color: 'orange' }],
        customFields: [
          { name: 'Budget', fieldType: 'number' },
          { name: 'Ready', fieldType: 'checkbox' },
        ],
        lists: [
          {
            title: 'Prep',
            cards: [
              {
                title: 'Finalize spec',
                startAt: '2026-01-05',
                dueAt: '2026-01-10',
                labels: ['Launch'],
                customValues: { Budget: 5000, Ready: true },
              },
            ],
          },
          {
            title: 'Ship',
            cards: [
              {
                title: 'Go live',
                startDate: '2026-01-11',
                dueDate: '2026-01-15',
                priority: 'high',
                customValues: { Budget: 12000, Ready: false },
              },
            ],
          },
        ],
        dependencies: [
          { fromTitle: 'Finalize spec', toTitle: 'Go live', type: 'FS', lagDays: 1 },
          { fromIndex: 0, toIndex: 1, type: 'SS', lagDays: 0 },
        ],
      }),
    )

    expect(plan.viewPreset).toBe('smartsheet')
    expect(plan.defaultView).toBe('timeline')
    expect(plan.labels).toHaveLength(1)
    expect(plan.customFields).toHaveLength(2)
    expect(plan.lists).toHaveLength(2)
    expect(plan.dependencies).toHaveLength(2)
  })

  it('previews, atomically applies full schema, and reverts cleanly with one-click undo', async () => {
    const t = (current = makeApp())
    const admin = await asUser(t.app, t.password, 'Alice', 'alice')
    const boardRes = await api(t.app, admin, '/api/boards', json({ title: 'AI Full Board Test' }))
    expect(boardRes.status).toBe(201)
    const boardId = boardRes.data.id as string

    // Preview (falls back to starter heuristic when no external BYOAI provider configured)
    const previewRes = await api(
      t.app,
      admin,
      `/api/boards/${boardId}/ai-plan/preview`,
      json({ prompt: 'Build a product launch timeline with budget tracking' }),
    )
    expect(previewRes.status).toBe(200)
    expect(previewRes.data.source).toBe('heuristic')
    expect(previewRes.data.diff.cardCount).toBeGreaterThanOrEqual(4)
    expect(previewRes.data.diff.newCustomFields.length).toBeGreaterThanOrEqual(2)

    // Apply atomically
    const applyRes = await api(
      t.app,
      admin,
      `/api/boards/${boardId}/ai-plan/apply`,
      json({ plan: previewRes.data.plan }),
    )
    expect(applyRes.status).toBe(201)
    const { batchId, result } = applyRes.data
    expect(batchId).toBeTruthy()
    expect(result.createdCount).toBeGreaterThanOrEqual(4)
    expect(result.customFieldCount).toBeGreaterThanOrEqual(2)
    expect(result.dependencyCount).toBeGreaterThanOrEqual(3)
    expect(result.defaultView).toBe('timeline')

    // Verify snapshot has the applied custom fields & dependencies
    const snapAfter = await api(t.app, admin, `/api/boards/${boardId}`)
    expect(snapAfter.data.cards.length).toBe(result.createdCount)
    expect(snapAfter.data.customFields.length).toBe(result.customFieldCount)
    expect(snapAfter.data.dependencies.length).toBe(result.dependencyCount)
    expect(snapAfter.data.board.defaultView).toBe('timeline')

    // One-click Undo
    const undoRes = await api(t.app, admin, `/api/boards/${boardId}/ai-plan/${batchId}/undo`, { method: 'POST' })
    expect(undoRes.status).toBe(200)
    expect(undoRes.data.ok).toBe(true)
    expect(undoRes.data.undone.removedCards).toBe(result.createdCount)
    expect(undoRes.data.undone.removedCustomFields).toBe(result.customFieldCount)
    expect(undoRes.data.undone.restoredView).toBe(true)

    const snapReverted = await api(t.app, admin, `/api/boards/${boardId}`)
    expect(snapReverted.data.cards.length).toBe(0)
    expect(snapReverted.data.customFields.length).toBe(0)
    expect(snapReverted.data.dependencies.length).toBe(0)
    expect(snapReverted.data.board.defaultView).toBeNull()
  })
})

describe('Gantt Baseline Snapshot + Slip Calculation + BYOAI Schedule Repair', () => {
  it('computes signed baseline slip days accurately', () => {
    expect(
      computeBaselineSlipDays(
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-05T17:00:00.000Z' },
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-08T17:00:00.000Z' },
      ),
    ).toBe(3)
    expect(
      computeBaselineSlipDays(
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-10T17:00:00.000Z' },
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-08T17:00:00.000Z' },
      ),
    ).toBe(-2)
    expect(
      computeBaselineSlipDays(
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-05T17:00:00.000Z' },
        { startAt: '2026-06-01T09:00:00.000Z', dueAt: '2026-06-05T17:00:00.000Z' },
      ),
    ).toBe(0)
  })

  it('supports baseline CRUD, schedule repair proposals, and atomic schedule apply', async () => {
    const t = (current = makeApp())
    const admin = await asUser(t.app, t.password, 'Alice', 'alice')
    const board = (await api(t.app, admin, '/api/boards', json({ title: 'Gantt Board' }))).data
    const list = (await api(t.app, admin, `/api/boards/${board.id}/lists`, json({ title: 'Phase 1' }))).data
    const c1 = (
      await api(
        t.app,
        admin,
        `/api/lists/${list.id}/cards`,
        json({
          title: 'Task A',
          startAt: '2026-01-01T09:00:00.000Z',
          dueAt: '2026-01-10T17:00:00.000Z',
        }),
      )
    ).data.cards[0]
    const c2 = (
      await api(
        t.app,
        admin,
        `/api/lists/${list.id}/cards`,
        json({
          title: 'Task B',
          startAt: '2026-01-11T09:00:00.000Z',
          dueAt: '2026-01-20T17:00:00.000Z',
        }),
      )
    ).data.cards[0]
    await api(
      t.app,
      admin,
      `/api/boards/${board.id}/dependencies`,
      json({
        predecessorCardId: c1.id,
        successorCardId: c2.id,
        depType: 'FS',
        lagDays: 0,
      }),
    )

    // Save Baseline
    const createRes = await api(t.app, admin, `/api/boards/${board.id}/baselines`, json({ name: 'Initial Baseline' }))
    expect(createRes.status).toBe(201)
    const baseline = createRes.data.baseline
    expect(baseline.name).toBe('Initial Baseline')
    expect(baseline.entries).toHaveLength(2)

    // List Baselines
    const listRes = await api(t.app, admin, `/api/boards/${board.id}/baselines`)
    expect(listRes.data.baselines.some((b: { id: string }) => b.id === baseline.id)).toBe(true)

    // Schedule Repair (heuristic fallback when no external AI key is configured)
    const repairRes = await api(
      t.app,
      admin,
      `/api/boards/${board.id}/ai/schedule-repair`,
      json({ prompt: 'Recover slip on Task A', baselineId: baseline.id }),
    )
    expect(repairRes.status).toBe(200)
    expect(repairRes.data.source).toBe('heuristic')
    expect(repairRes.data.options).toHaveLength(2)
    expect(repairRes.data.options[0].changes.length).toBeGreaterThan(0)

    // Apply Option atomically
    const applySchedRes = await api(
      t.app,
      admin,
      `/api/boards/${board.id}/timeline/apply-schedule`,
      json({ changes: repairRes.data.options[0].changes }),
    )
    expect(applySchedRes.status).toBe(200)
    expect(applySchedRes.data.updatedCount).toBe(repairRes.data.options[0].changes.length)

    // Delete Baseline
    const delRes = await api(t.app, admin, `/api/baselines/${baseline.id}`, { method: 'DELETE' })
    expect(delRes.status).toBe(200)
    const listAfter = await api(t.app, admin, `/api/boards/${board.id}/baselines`)
    expect(listAfter.data.baselines).toHaveLength(0)
  })
})

describe('Plain-English Automations ("Prompt-to-Rule")', () => {
  it('parses plain English deterministically and blocks private/loopback webhook URLs', () => {
    const r1 = parsePromptToRuleDeterministic('When a card moves to Done, mark due complete')
    expect(r1.triggerType).toBe('card_moved')
    expect(r1.condition.listName).toBe('Done')
    expect(r1.actionType).toBe('set_due_complete')
    expect(r1.action.dueComplete).toBe(true)

    const r2 = parsePromptToRuleDeterministic('When a card is created, add label Triage')
    expect(r2.triggerType).toBe('card_created')
    expect(r2.actionType).toBe('add_label')
    expect(r2.action.labelName).toBe('Triage')

    expect(isSafePublicWebhookUrl('https://hooks.example.com/woodstack')).toBe(true)
    expect(isSafePublicWebhookUrl('http://127.0.0.1:8080/hook')).toBe(false)
    expect(isSafePublicWebhookUrl('http://localhost/hook')).toBe(false)
    expect(isSafePublicWebhookUrl('http://169.254.169.254/latest/meta-data')).toBe(false)
    expect(isSafePublicWebhookUrl('http://10.0.0.5/internal')).toBe(false)
  })

  it('executes rules on card_created and card_moved, increments run_count, respects disable toggle, and enforces max-depth=1 loop guard', async () => {
    const t = (current = makeApp())
    const admin = await asUser(t.app, t.password, 'Alice', 'alice')
    const board = (await api(t.app, admin, '/api/boards', json({ title: 'Rules Board' }))).data
    const todo = (await api(t.app, admin, `/api/boards/${board.id}/lists`, json({ title: 'To Do' }))).data
    const done = (await api(t.app, admin, `/api/boards/${board.id}/lists`, json({ title: 'Done' }))).data

    // Generate rule via API
    const genRes = await api(
      t.app,
      admin,
      `/api/boards/${board.id}/rules/generate`,
      json({ prompt: 'When a card moves to Done, mark due complete' }),
    )
    expect(genRes.status).toBe(200)
    expect(genRes.data.source).toBe('heuristic')

    // Save generated rule
    const savedMoveRule = (await api(t.app, admin, `/api/boards/${board.id}/rules`, json(genRes.data.rule))).data.rule

    // Save card_created rule that adds label "Triage"
    const savedCreateRule = (
      await api(
        t.app,
        admin,
        `/api/boards/${board.id}/rules`,
        json({
          name: 'Auto-tag new cards',
          triggerType: 'card_created',
          condition: {},
          actionType: 'add_label',
          action: { labelName: 'Triage' },
        }),
      )
    ).data.rule

    // Reject unsafe private webhook rule
    const badWebhookRes = await api(
      t.app,
      admin,
      `/api/boards/${board.id}/rules`,
      json({
        name: 'SSRF attempt',
        triggerType: 'card_created',
        actionType: 'notify_webhook',
        action: { webhookUrl: 'http://127.0.0.1:3000/secret' },
      }),
    )
    expect(badWebhookRes.status).toBe(400)

    // Create card -> triggers card_created rule
    const card = (
      await api(
        t.app,
        admin,
        `/api/lists/${todo.id}/cards`,
        json({ title: 'Ship v1', dueAt: '2026-07-01T17:00:00.000Z' }),
      )
    ).data.cards[0]
    expect(card.labelIds.length).toBe(1)
    expect(card.dueComplete).toBe(false)

    // Move card to Done -> triggers card_moved rule marking due_complete = true
    const moved = (
      await api(t.app, admin, `/api/cards/${card.id}/move`, json({ listId: done.id, index: 0 }))
    ).data
    expect(moved.dueComplete).toBe(true)

    // Verify run_count incremented
    const rulesList = (await api(t.app, admin, `/api/boards/${board.id}/rules`)).data.rules as Array<{ id: string; runCount: number }>
    expect(rulesList.find((r) => r.id === savedMoveRule.id)?.runCount).toBe(1)
    expect(rulesList.find((r) => r.id === savedCreateRule.id)?.runCount).toBe(1)

    // Disable card_created rule -> creating another card does not add label
    await api(t.app, admin, `/api/rules/${savedCreateRule.id}`, { ...json({ enabled: false }), method: 'PATCH' })
    const card2 = (await api(t.app, admin, `/api/lists/${todo.id}/cards`, json({ title: 'No label' }))).data.cards[0]
    expect(card2.labelIds.length).toBe(0)

    // Loop guard test: Ping/Pong move_to_list rules must NOT recurse infinitely
    await api(
      t.app,
      admin,
      `/api/boards/${board.id}/rules`,
      json({
        name: 'Ping',
        triggerType: 'card_moved',
        condition: { listName: 'Done' },
        actionType: 'move_to_list',
        action: { listName: 'To Do' },
      }),
    )
    await api(
      t.app,
      admin,
      `/api/boards/${board.id}/rules`,
      json({
        name: 'Pong',
        triggerType: 'card_moved',
        condition: { listName: 'To Do' },
        actionType: 'move_to_list',
        action: { listName: 'Done' },
      }),
    )
    const loopRes = await api(t.app, admin, `/api/cards/${card2.id}/move`, json({ listId: done.id, index: 0 }))
    expect(loopRes.status).toBe(200)
  })
})

describe('Saved Filtered Views & Cross-Board My Work Inbox', () => {
  it('supports Saved Filtered Views CRUD', async () => {
    const t = (current = makeApp())
    const admin = await asUser(t.app, t.password, 'Alice', 'alice')
    const board = (await api(t.app, admin, '/api/boards', json({ title: 'Views Board' }))).data

    const created = await api(
      t.app,
      admin,
      `/api/boards/${board.id}/saved-views`,
      json({
        name: 'Overdue Table',
        viewType: 'table',
        filter: { due: 'overdue', q: 'urgent' },
      }),
    )
    expect(created.status).toBe(201)
    const view = created.data.view
    expect(view.name).toBe('Overdue Table')
    expect(view.viewType).toBe('table')
    expect(view.filter.due).toBe('overdue')

    const listed = await api(t.app, admin, `/api/boards/${board.id}/saved-views`)
    expect(listed.data.views.some((v: { id: string }) => v.id === view.id)).toBe(true)

    const del = await api(t.app, admin, `/api/saved-views/${view.id}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
    const listedAfter = await api(t.app, admin, `/api/boards/${board.id}/saved-views`)
    expect(listedAfter.data.views).toHaveLength(0)
  })

  it('groups assigned cards across accessible boards in /api/my-work and enforces private board authorization', async () => {
    const t = (current = makeApp())
    const admin = await asUser(t.app, t.password, 'Alice', 'alice')
    const bob = await asUser(t.app, t.password, 'Bob', 'bob')
    const bobMember = t.ctx.db.get<{ id: string }>('SELECT id FROM members WHERE username = ?', ['bob'])!
    const aliceMember = t.ctx.db.get<{ id: string }>('SELECT id FROM members WHERE username = ?', ['alice'])!

    // Shared workspace board
    const b1 = (await api(t.app, admin, '/api/boards', json({ title: 'Shared Eng', visibility: 'workspace' }))).data
    const l1 = (await api(t.app, admin, `/api/boards/${b1.id}/lists`, json({ title: 'Work' }))).data

    // Private board (only Alice has access, Bob does NOT)
    const b2 = (await api(t.app, admin, '/api/boards', json({ title: 'Private Exec', visibility: 'private' }))).data
    const l2 = (await api(t.app, admin, `/api/boards/${b2.id}/lists`, json({ title: 'Secret' }))).data

    const now = Date.now()
    const pastIso = new Date(now - 3 * 86400_000).toISOString()
    const soonIso = new Date(now + 2 * 86400_000).toISOString()
    const futureIso = new Date(now + 20 * 86400_000).toISOString()

    // Cards assigned to Bob on shared board
    await api(t.app, admin, `/api/lists/${l1.id}/cards`, json({ title: 'Overdue Task', dueAt: pastIso, memberIds: [bobMember.id] }))
    await api(t.app, admin, `/api/lists/${l1.id}/cards`, json({ title: 'Soon Task', dueAt: soonIso, memberIds: [bobMember.id] }))
    await api(t.app, admin, `/api/lists/${l1.id}/cards`, json({ title: 'Future Task', dueAt: futureIso, memberIds: [bobMember.id] }))
    await api(t.app, admin, `/api/lists/${l1.id}/cards`, json({ title: 'Undated Task', memberIds: [bobMember.id] }))

    // Card on private board (even if Bob were somehow in card_members, private board must be excluded)
    const privCard = (
      await api(t.app, admin, `/api/lists/${l2.id}/cards`, json({ title: 'Private Task', dueAt: soonIso, memberIds: [aliceMember.id] }))
    ).data.cards[0]
    t.ctx.db.run('INSERT OR IGNORE INTO card_members (card_id, member_id, added_at) VALUES (?, ?, ?)', [privCard.id, bobMember.id, new Date().toISOString()])

    const bobWork = (await api(t.app, bob, '/api/my-work')).data
    expect(bobWork.total).toBe(4)
    expect(bobWork.overdue.map((c: { title: string }) => c.title)).toEqual(['Overdue Task'])
    expect(bobWork.dueSoon.map((c: { title: string }) => c.title)).toEqual(['Soon Task'])
    expect(bobWork.upcoming.map((c: { title: string }) => c.title)).toEqual(['Future Task'])
    expect(bobWork.noDueDate.map((c: { title: string }) => c.title)).toEqual(['Undated Task'])
  })
})
