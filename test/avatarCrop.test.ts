import { describe, expect, it } from 'vitest'
import {
  INITIAL_CROP,
  MAX_ZOOM,
  clampPan,
  clampZoom,
  coverScale,
  imageBox,
  panBy,
  panLimits,
  sourceRect,
  wheelZoomFactor,
  zoomTo,
} from '../src/client/avatarCrop'

const VIEW = 300

/** Asserts the drawn image fully covers the stage square. */
function expectCovers(state: { zoom: number; panX: number; panY: number }, w: number, h: number, view = VIEW) {
  const box = imageBox(state, w, h, view)
  expect(box.left).toBeLessThanOrEqual(1e-6)
  expect(box.top).toBeLessThanOrEqual(1e-6)
  expect(box.left + box.width).toBeGreaterThanOrEqual(view - 1e-6)
  expect(box.top + box.height).toBeGreaterThanOrEqual(view - 1e-6)
  const r = sourceRect(state, w, h, view)
  expect(r.sx).toBeGreaterThanOrEqual(-1e-6)
  expect(r.sy).toBeGreaterThanOrEqual(-1e-6)
  expect(r.sx + r.size).toBeLessThanOrEqual(w + 1e-6)
  expect(r.sy + r.size).toBeLessThanOrEqual(h + 1e-6)
}

describe('avatar crop math', () => {
  it('cover-fits landscape, portrait and square images at zoom 1', () => {
    expect(coverScale(4000, 3000, VIEW)).toBeCloseTo(VIEW / 3000)
    expect(coverScale(3000, 4000, VIEW)).toBeCloseTo(VIEW / 3000)
    expect(coverScale(1000, 1000, VIEW)).toBeCloseTo(VIEW / 1000)
  })

  it('centres the initial crop for every orientation', () => {
    for (const [w, h] of [[4000, 3000], [3000, 4000], [1000, 1000], [6000, 1000], [1000, 6000]]) {
      const r = sourceRect(INITIAL_CROP, w, h, VIEW)
      const side = Math.min(w, h)
      expect(r.size).toBeCloseTo(side)
      expect(r.sx).toBeCloseTo((w - side) / 2)
      expect(r.sy).toBeCloseTo((h - side) / 2)
      expectCovers(INITIAL_CROP, w, h)
    }
  })

  it('clamps zoom between 1x and 4x', () => {
    expect(clampZoom(0.2)).toBe(1)
    expect(clampZoom(9)).toBe(MAX_ZOOM)
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(2.5)).toBe(2.5)
  })

  it('zooming halves the visible source square at 2x and keeps it centred', () => {
    const z = zoomTo(INITIAL_CROP, 2, 4000, 3000, VIEW)
    const r = sourceRect(z, 4000, 3000, VIEW)
    expect(r.size).toBeCloseTo(1500)
    expect(r.sx).toBeCloseTo(2000 - 750)
    expect(r.sy).toBeCloseTo(1500 - 750)
  })

  it('keeps the centre point stable when zooming in and back out after panning', () => {
    const panned = panBy(INITIAL_CROP, -120, 0, 4000, 3000, VIEW)
    const before = sourceRect(panned, 4000, 3000, VIEW)
    const centreBefore = before.sx + before.size / 2
    const zoomed = zoomTo(panned, 2, 4000, 3000, VIEW)
    const after = sourceRect(zoomed, 4000, 3000, VIEW)
    expect(after.sx + after.size / 2).toBeCloseTo(centreBefore)
    const back = zoomTo(zoomed, 1, 4000, 3000, VIEW)
    expect(back.panX).toBeCloseTo(panned.panX)
  })

  it('clamps panning so a landscape image never shows gaps', () => {
    const far = panBy(INITIAL_CROP, 100000, -100000, 4000, 3000, VIEW)
    const { maxX, maxY } = panLimits(4000, 3000, VIEW, 1)
    expect(maxX).toBeCloseTo((4000 * (VIEW / 3000) - VIEW) / 2)
    expect(maxY).toBeCloseTo(0)
    expect(far.panX).toBeCloseTo(maxX)
    expect(far.panY).toBe(0)
    expectCovers(far, 4000, 3000)
    const r = sourceRect(far, 4000, 3000, VIEW)
    expect(r.sx).toBeCloseTo(0) // dragging right reveals the left edge
  })

  it('clamps panning for portrait images and allows vertical movement only', () => {
    const far = panBy(INITIAL_CROP, 5000, 5000, 3000, 4000, VIEW)
    expect(far.panX).toBe(0)
    expect(far.panY).toBeGreaterThan(0)
    expectCovers(far, 3000, 4000)
    const r = sourceRect(far, 3000, 4000, VIEW)
    expect(r.sy).toBeCloseTo(0)
  })

  it('square images cannot pan at 1x but can once zoomed', () => {
    const at1 = panBy(INITIAL_CROP, 80, 80, 1000, 1000, VIEW)
    expect(at1.panX).toBe(0)
    expect(at1.panY).toBe(0)
    const zoomed = zoomTo(at1, 3, 1000, 1000, VIEW)
    const moved = panBy(zoomed, 80, -40, 1000, 1000, VIEW)
    expect(moved.panX).toBeCloseTo(80)
    expect(moved.panY).toBeCloseTo(-40)
    expectCovers(moved, 1000, 1000)
  })

  it('zooming out re-clamps a pan that would otherwise expose an edge', () => {
    const zoomed = zoomTo(INITIAL_CROP, 4, 4000, 3000, VIEW)
    const edge = panBy(zoomed, -100000, 100000, 4000, 3000, VIEW)
    expectCovers(edge, 4000, 3000)
    const out = zoomTo(edge, 1, 4000, 3000, VIEW)
    expectCovers(out, 4000, 3000)
    const { maxX } = panLimits(4000, 3000, VIEW, 1)
    expect(Math.abs(out.panX)).toBeLessThanOrEqual(maxX + 1e-6)
  })

  it('never exposes gaps across many zooms, pans and view sizes', () => {
    const shapes: [number, number][] = [[4000, 3000], [3000, 4000], [800, 800], [5000, 700], [640, 4800], [123, 456]]
    for (const [w, h] of shapes) {
      for (const view of [220, 300, 320]) {
        for (const zoom of [0.5, 1, 1.3, 2, 3.7, 4, 6]) {
          for (const dx of [-9999, -50, 0, 37, 9999]) {
            for (const dy of [-9999, -20, 0, 61, 9999]) {
              const s = panBy(zoomTo(INITIAL_CROP, zoom, w, h, view), dx, dy, w, h, view)
              expectCovers(s, w, h, view)
            }
          }
        }
      }
    }
  })

  it('the source square maps to the full 512px output regardless of stage size', () => {
    const s = panBy(zoomTo(INITIAL_CROP, 2.5, 3000, 4000, 260), 30, -45, 3000, 4000, 260)
    const r = sourceRect(s, 3000, 4000, 260)
    const box = imageBox(s, 3000, 4000, 260)
    // Stage-space position of the source rect's top-left must land on the stage origin.
    expect(box.left + r.sx * box.scale).toBeCloseTo(0)
    expect(box.top + r.sy * box.scale).toBeCloseTo(0)
    expect(r.size * box.scale).toBeCloseTo(260)
  })

  it('clamps invalid pan values', () => {
    const s = clampPan({ zoom: 2, panX: Number.NaN, panY: Number.POSITIVE_INFINITY }, 1000, 1000, VIEW)
    expect(s.panX).toBe(0)
    expect(s.panY).toBe(0)
  })

  it('wheel up zooms in, wheel down zooms out', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1)
    expect(wheelZoomFactor(100)).toBeLessThan(1)
    expect(wheelZoomFactor(0)).toBe(1)
    expect(wheelZoomFactor(-3, 1)).toBeGreaterThan(1)
  })
})
