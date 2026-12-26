/**
 * Pure crop math for the profile picture editor.
 *
 * Model (all in CSS pixels of the square crop stage):
 * - The stage is a square of side `view`; the circular crop is the inscribed circle.
 * - At zoom 1 the image is "cover" fitted: its shorter side exactly fills the stage.
 * - `zoom` multiplies that base scale (1..MAX_ZOOM).
 * - `panX`/`panY` are the offset of the image centre from the stage centre.
 *   Pan is clamped so the image always covers the whole stage (no empty gaps).
 */

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4
export const OUTPUT_EDGE = 512

export interface CropState {
  zoom: number
  panX: number
  panY: number
}

export interface SourceRect {
  sx: number
  sy: number
  size: number
}

export const INITIAL_CROP: CropState = { zoom: 1, panX: 0, panY: 0 }

const EPS = 1e-9

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/** Scale (stage px per image px) at zoom 1, so the shorter image side fills the stage. */
export function coverScale(imgW: number, imgH: number, view: number): number {
  const shorter = Math.min(imgW, imgH)
  if (!(shorter > 0) || !(view > 0)) return 1
  return view / shorter
}

/** Total scale (stage px per image px) at a given zoom. */
export function totalScale(imgW: number, imgH: number, view: number, zoom: number): number {
  return coverScale(imgW, imgH, view) * clampZoom(zoom)
}

/** Largest pan offsets (in stage px) that still keep the stage fully covered. */
export function panLimits(imgW: number, imgH: number, view: number, zoom: number): { maxX: number; maxY: number } {
  const s = totalScale(imgW, imgH, view, zoom)
  return {
    maxX: Math.max(0, (imgW * s - view) / 2),
    maxY: Math.max(0, (imgH * s - view) / 2),
  }
}

function clampAbs(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0
  if (limit <= EPS) return 0
  if (Math.abs(value) <= limit + EPS) return Math.abs(value) <= EPS ? 0 : value
  return value < 0 ? -limit : limit
}

export function clampPan(state: CropState, imgW: number, imgH: number, view: number): CropState {
  const zoom = clampZoom(state.zoom)
  const { maxX, maxY } = panLimits(imgW, imgH, view, zoom)
  return { zoom, panX: clampAbs(state.panX, maxX), panY: clampAbs(state.panY, maxY) }
}

/** Move the image by (dx, dy) stage pixels, clamped. */
export function panBy(state: CropState, dx: number, dy: number, imgW: number, imgH: number, view: number): CropState {
  return clampPan({ zoom: state.zoom, panX: state.panX + dx, panY: state.panY + dy }, imgW, imgH, view)
}

/**
 * Change zoom while keeping the image point under the stage centre fixed on screen.
 * Pan offsets scale with the zoom ratio, then get clamped.
 */
export function zoomTo(state: CropState, nextZoom: number, imgW: number, imgH: number, view: number): CropState {
  const from = clampZoom(state.zoom)
  const to = clampZoom(nextZoom)
  const ratio = to / from
  return clampPan({ zoom: to, panX: state.panX * ratio, panY: state.panY * ratio }, imgW, imgH, view)
}

/** Where the image is drawn inside the stage (top-left corner and size, stage px). */
export function imageBox(state: CropState, imgW: number, imgH: number, view: number) {
  const c = clampPan(state, imgW, imgH, view)
  const s = totalScale(imgW, imgH, view, c.zoom)
  const width = imgW * s
  const height = imgH * s
  return { left: view / 2 + c.panX - width / 2, top: view / 2 + c.panY - height / 2, width, height, scale: s }
}

/**
 * The square of the source image (in image pixels) that is visible inside the crop stage.
 * Drawing this square onto a 512x512 canvas reproduces exactly what the user sees.
 */
export function sourceRect(state: CropState, imgW: number, imgH: number, view: number): SourceRect {
  const box = imageBox(state, imgW, imgH, view)
  let size = view / box.scale
  size = Math.min(size, imgW, imgH)
  let sx = -box.left / box.scale
  let sy = -box.top / box.scale
  sx = Math.min(Math.max(0, sx), Math.max(0, imgW - size))
  sy = Math.min(Math.max(0, sy), Math.max(0, imgH - size))
  return { sx, sy, size }
}

/** Convert a wheel delta into a zoom multiplier (scroll up = zoom in). */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  const clamped = Math.max(-240, Math.min(240, px))
  return Math.exp(-clamped * 0.0025)
}
