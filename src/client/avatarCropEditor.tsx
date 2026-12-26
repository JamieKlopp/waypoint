import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  INITIAL_CROP,
  MAX_ZOOM,
  MIN_ZOOM,
  OUTPUT_EDGE,
  clampPan,
  imageBox,
  panBy,
  sourceRect,
  wheelZoomFactor,
  zoomTo,
  type CropState,
} from './avatarCrop'

/** Saved crop settings. Pan offsets are in stage pixels of the stage size `view` they were saved at. */
export interface SavedCrop {
  zoom: number
  panX: number
  panY: number
  view: number
}

export interface CropSource {
  url: string
  /** True when the URL is an object URL this editor owns and must revoke. */
  owned: boolean
  name: string
  /** Crop to start from when re-adjusting a saved picture. */
  initialCrop?: SavedCrop | null
}

/** Renders the visible crop square to a 512x512 PNG blob. */
export async function renderCrop(img: HTMLImageElement, state: CropState, view: number): Promise<Blob> {
  const rect = sourceRect(state, img.naturalWidth, img.naturalHeight, view)
  const canvas = document.createElement('canvas')
  canvas.width = OUTPUT_EDGE
  canvas.height = OUTPUT_EDGE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Your browser could not prepare the picture.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, rect.sx, rect.sy, rect.size, rect.size, 0, 0, OUTPUT_EDGE, OUTPUT_EDGE)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Your browser could not prepare the picture.')
  return blob
}

export function AvatarCropEditor({
  source,
  saving,
  error,
  onCancel,
  onChooseAnother,
  onSave,
}: {
  source: CropSource
  saving: boolean
  error: string
  onCancel: () => void
  onChooseAnother: () => void
  onSave: (blob: Blob, crop: SavedCrop) => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [view, setView] = useState(300)
  const [measured, setMeasured] = useState(false)
  const [crop, setCrop] = useState<CropState>(INITIAL_CROP)
  const [preparing, setPreparing] = useState(false)
  const [localError, setLocalError] = useState('')
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ dist: number; zoom: number } | null>(null)
  const cropRef = useRef(crop)
  cropRef.current = crop
  const naturalRef = useRef(natural)
  naturalRef.current = natural
  const viewRef = useRef(view)
  viewRef.current = view

  // Measure the stage so the math uses its real size (it shrinks on small screens).
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => {
      const size = stage.clientWidth
      if (size > 0) {
        setView(size)
        setMeasured(true)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  // Re-clamp when the stage size changes.
  useEffect(() => {
    if (!natural) return
    setCrop((c) => clampPan(c, natural.w, natural.h, view))
  }, [view, natural])

  // Saved crop waiting to be applied once the image size and stage size are known.
  const pendingInitial = useRef<SavedCrop | null>(null)
  const appliedView = useRef<number | null>(null)

  // New source: start from the saved crop when re-adjusting, otherwise centred at 1x.
  useEffect(() => {
    setNatural(null)
    setLoadError('')
    setCrop(INITIAL_CROP)
    pendingInitial.current = source.initialCrop ?? null
    appliedView.current = null
    const img = imgRef.current
    if (img && img.complete && img.naturalWidth > 0) setNatural({ w: img.naturalWidth, h: img.naturalHeight })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url])

  useEffect(() => {
    const saved = pendingInitial.current
    if (!saved || !natural || !measured || !(view > 0)) return
    pendingInitial.current = null
    const ratio = saved.view > 0 ? view / saved.view : 1
    setCrop(clampPan({ zoom: saved.zoom, panX: saved.panX * ratio, panY: saved.panY * ratio }, natural.w, natural.h, view))
    appliedView.current = view
  }, [natural, view, measured])

  // Escape closes, Tab stays inside the dialog, and focus returns to where it was.
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusTimer = window.setTimeout(() => saveRef.current?.focus(), 0)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCancel()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = previousOverflow
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus()
    }
  }, [onCancel])

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const n = naturalRef.current
      if (!n) return
      const c = cropRef.current
      setCrop(zoomTo(c, c.zoom * wheelZoomFactor(event.deltaY, event.deltaMode), n.w, n.h, viewRef.current))
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values())
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: cropRef.current.zoom }
    }
    stageRef.current?.focus({ preventScroll: true })
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(event.pointerId)
    if (!prev || !natural) return
    const next = { x: event.clientX, y: event.clientY }
    pointers.current.set(event.pointerId, next)
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = Array.from(pointers.current.values())
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      if (pinch.current.dist > 0) {
        const target = pinch.current.zoom * (dist / pinch.current.dist)
        setCrop((c) => zoomTo(c, target, natural.w, natural.h, view))
      }
      return
    }
    const dx = next.x - prev.x
    const dy = next.y - prev.y
    setCrop((c) => panBy(c, dx, dy, natural.w, natural.h, view))
  }

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    if (pointers.current.size < 2) pinch.current = null
  }

  const onStageKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!natural) return
    const step = event.shiftKey ? 30 : 10
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    if (moves[event.key]) {
      event.preventDefault()
      const [dx, dy] = moves[event.key]
      // Arrow keys move the crop window, so the image shifts the other way.
      setCrop((c) => panBy(c, -dx, -dy, natural.w, natural.h, view))
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      setCrop((c) => zoomTo(c, c.zoom + 0.25, natural.w, natural.h, view))
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      setCrop((c) => zoomTo(c, c.zoom - 0.25, natural.w, natural.h, view))
    }
  }

  const setZoom = useCallback((zoom: number) => {
    const n = naturalRef.current
    if (!n) return
    setCrop((c) => zoomTo(c, zoom, n.w, n.h, viewRef.current))
  }, [])

  const reset = () => {
    const n = naturalRef.current
    setCrop(n ? clampPan(INITIAL_CROP, n.w, n.h, viewRef.current) : INITIAL_CROP)
  }

  async function save() {
    const img = imgRef.current
    if (!img || !natural) return
    setLocalError('')
    setPreparing(true)
    try {
      const blob = await renderCrop(img, crop, view)
      onSave(blob, { zoom: crop.zoom, panX: crop.panX, panY: crop.panY, view })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not prepare the picture.')
    } finally {
      setPreparing(false)
    }
  }

  const box = natural ? imageBox(crop, natural.w, natural.h, view) : null
  const busy = saving || preparing
  const shownError = localError || loadError || error

  return (
    <div className="backdrop avatar-crop-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel() }}>
      <div
        ref={dialogRef}
        className="dialog avatar-crop-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-crop-title"
      >
        <header className="dialog-head">
          <h2 id="avatar-crop-title">Adjust profile picture</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close" disabled={busy}>×</button>
        </header>
        <div className="dialog-body avatar-crop-body">
          <p className="muted avatar-crop-help" id="avatar-crop-help">Drag the photo to recenter it. Use the slider, the buttons, or the scroll wheel to zoom.</p>
          <div
            ref={stageRef}
            className="avatar-crop-stage"
            tabIndex={0}
            role="application"
            aria-label="Crop area. Drag to move the photo, arrow keys to nudge, plus and minus to zoom."
            aria-describedby="avatar-crop-help"
            data-zoom={crop.zoom.toFixed(2)}
            data-pan-x={crop.panX.toFixed(1)}
            data-pan-y={crop.panY.toFixed(1)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onLostPointerCapture={endPointer}
            onKeyDown={onStageKey}
          >
            <img
              ref={imgRef}
              className="avatar-crop-image"
              src={source.url}
              alt=""
              draggable={false}
              onLoad={(event) => {
                const el = event.currentTarget
                setNatural({ w: el.naturalWidth, h: el.naturalHeight })
              }}
              onError={() => setLoadError('That image could not be opened. Try a different PNG, JPEG, WebP or GIF file.')}
              style={box ? { width: box.width, height: box.height, transform: `translate(${box.left}px, ${box.top}px)` } : { visibility: 'hidden' }}
            />
            <div className="avatar-crop-mask" aria-hidden="true" />
          </div>

          <div className="avatar-crop-zoom">
            <button type="button" className="ghost avatar-crop-step" aria-label="Zoom out" disabled={!natural || crop.zoom <= MIN_ZOOM} onClick={() => setZoom(crop.zoom - 0.25)}>−</button>
            <input
              type="range"
              className="avatar-crop-slider"
              aria-label="Zoom"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.01}
              value={crop.zoom}
              disabled={!natural}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <button type="button" className="ghost avatar-crop-step" aria-label="Zoom in" disabled={!natural || crop.zoom >= MAX_ZOOM} onClick={() => setZoom(crop.zoom + 0.25)}>+</button>
            <output className="avatar-crop-level" aria-label="Zoom level">{crop.zoom.toFixed(1)}×</output>
            <button type="button" className="ghost avatar-crop-reset" onClick={reset} disabled={!natural}>Reset</button>
          </div>

          {shownError && <p className="banner bad" role="alert">{shownError}</p>}

          <div className="avatar-crop-actions">
            <button type="button" className="ghost" onClick={onChooseAnother} disabled={busy}>Choose another photo</button>
            <span className="avatar-crop-spacer" />
            <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>
            <button ref={saveRef} type="button" className="primary" onClick={() => void save()} disabled={busy || !natural || !!loadError}>
              {busy ? 'Saving…' : 'Save photo'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
