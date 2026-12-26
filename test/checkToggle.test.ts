import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toggleCheckItem, reconcileLoadedCard, checkToggleEpoch } from '../src/client/checkToggle'
import { useStore } from '../src/client/store'
import type { BoardSnapshot, CardDetail } from '../src/shared/types'

function makeCard(checked: boolean[]): CardDetail {
  return {
    id: 'card1',
    counts: { comments: 0, attachments: 0, checkItems: checked.length, checkItemsChecked: checked.filter(Boolean).length },
    checklists: [
      {
        id: 'cl1',
        cardId: 'card1',
        title: 'Checklist',
        items: checked.map((value, index) => ({
          id: 'it' + index,
          checklistId: 'cl1',
          text: 'Item ' + index,
          checked: value,
          checkedAt: null,
          checkedBy: null,
          assigneeId: null,
          startAt: null,
          dueAt: null,
        })),
      },
    ],
  } as unknown as CardDetail
}

function makeSnapshot(checkedCount: number, total: number): BoardSnapshot {
  return {
    board: { id: 'b1' },
    lists: [],
    cards: [{ id: 'card1', counts: { comments: 0, attachments: 0, checkItems: total, checkItemsChecked: checkedCount } }],
    members: [],
    labels: [],
  } as unknown as BoardSnapshot
}

const checkedOf = (id: string) => useStore.getState().card!.checklists[0].items.find((item) => item.id === id)!.checked
const badge = () => useStore.getState().snapshot!.cards[0].counts.checkItemsChecked
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

let calls: { id: string; checked: boolean; resolve: (ok: boolean) => void }[] = []

beforeEach(() => {
  calls = []
  vi.stubGlobal("document", { querySelector: () => null })
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    const id = String(_url).split('/').pop()!
    const body = JSON.parse(String(init.body)) as { checked: boolean }
    return new Promise<Response>((resolve) => {
      calls.push({
        id,
        checked: body.checked,
        resolve: (ok) =>
          resolve(ok ? new Response('{}', { status: 200 }) : new Response(JSON.stringify({ message: 'Nope' }), { status: 500 })),
      })
    })
  })
  useStore.setState({ card: makeCard([false, false]), snapshot: makeSnapshot(0, 2), toast: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('optimistic checklist toggles', () => {
  it('ticks immediately, before the server answers, and updates the board badge', async () => {
    const refresh = vi.fn(async () => {})
    toggleCheckItem('card1', 'it0', true, refresh, () => {})
    expect(checkedOf('it0')).toBe(true)
    expect(badge()).toBe(1)
    expect(calls).toHaveLength(1)
    calls[0].resolve(true)
    await tick()
    await tick()
    expect(checkedOf('it0')).toBe(true)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('rolls back and reports an error when the save fails', async () => {
    const errors: string[] = []
    toggleCheckItem('card1', 'it1', true, async () => {}, (text) => errors.push(text))
    expect(checkedOf('it1')).toBe(true)
    calls[0].resolve(false)
    await tick()
    await tick()
    expect(checkedOf('it1')).toBe(false)
    expect(badge()).toBe(0)
    expect(errors[0]).toMatch(/put back/)
  })

  it('handles rapid clicks: sends in order and ends on the latest click', async () => {
    const refresh = vi.fn(async () => {})
    toggleCheckItem('card1', 'it0', true, refresh, () => {})
    toggleCheckItem('card1', 'it0', false, refresh, () => {})
    toggleCheckItem('card1', 'it0', true, refresh, () => {})
    expect(checkedOf('it0')).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].checked).toBe(true)
    calls[0].resolve(true)
    await tick()
    await tick()
    // Only the latest desired state (true) is needed; it is already confirmed.
    expect(calls).toHaveLength(1)
    expect(checkedOf('it0')).toBe(true)
    expect(badge()).toBe(1)
  })

  it('sends the newer state when an earlier request fails after a newer click', async () => {
    const errors: string[] = []
    toggleCheckItem('card1', 'it0', true, async () => {}, (text) => errors.push(text))
    toggleCheckItem('card1', 'it0', false, async () => {}, (text) => errors.push(text))
    expect(checkedOf('it0')).toBe(false)
    calls[0].resolve(false)
    await tick()
    await tick()
    // Latest click wants false, which is what the server still has; nothing to roll back, no error.
    expect(checkedOf('it0')).toBe(false)
  })

  it('does not let a stale reload overwrite a newer toggle', async () => {
    toggleCheckItem('card1', 'it0', true, async () => {}, () => {})
    const started = checkToggleEpoch()
    toggleCheckItem('card1', 'it0', false, async () => {}, () => {})
    const stale = makeCard([true, false])
    const merged = reconcileLoadedCard(stale, useStore.getState().card, started)
    expect(merged.checklists[0].items[0].checked).toBe(false)
  })
})
