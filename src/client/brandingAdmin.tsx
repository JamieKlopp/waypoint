import { useCallback, useEffect, useRef, useState } from 'react'
import { generateInstallationName } from '../shared/installationNames'
import { api } from './api'
import { refreshBrandingClient } from './brandingClient'
import { WaypointLogotype } from './logotype'
import { messageOf } from './ui'

interface BrandingState {
  instanceLabel: string | null
  adminInstanceLabel: string | null
  environmentInstanceLabel: string | null
  labelSource: 'admin' | 'environment' | 'none'
  instanceLogoUrl: string | null
  hasUploadedLogo: boolean
  maxLabelLength: number
  maxLogoBytes: number
}

/** Admin Console: enterprise co-branding. Adds an installation label and logo beside the Woodstack brand. */
export function BrandingPanel({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<BrandingState | null>(null)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const s = await api<BrandingState>('api/admin/branding')
      setState(s)
      setLabel(s.adminInstanceLabel ?? s.instanceLabel ?? '')
    } catch (err) {
      setError(messageOf(err))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const run = async (fn: () => Promise<BrandingState>, message: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const s = await fn()
      setState(s)
      setLabel(s.adminInstanceLabel ?? s.instanceLabel ?? '')
      await refreshBrandingClient()
      setNotice(message)
      onChanged?.()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const save = () =>
    run(
      () => api<BrandingState>('api/admin/branding', { method: 'PATCH', body: JSON.stringify({ instanceLabel: label }) }),
      label.trim() ? 'Installation label saved.' : 'Installation label cleared.',
    )
  const clear = () =>
    run(() => api<BrandingState>('api/admin/branding', { method: 'PATCH', body: JSON.stringify({ instanceLabel: null }) }), 'Installation label cleared.')

  const upload = async (file: File | undefined) => {
    if (!file) return
    if (file.size > (state?.maxLogoBytes ?? 2 * 1024 * 1024)) {
      setError('Logo images must be 2 MB or smaller.')
      return
    }
    const form = new FormData()
    form.append('file', file)
    await run(() => api<BrandingState>('api/admin/branding/logo', { method: 'POST', body: form }), 'Enterprise logo saved.')
    if (fileRef.current) fileRef.current.value = ''
  }
  const removeLogo = () => run(() => api<BrandingState>('api/admin/branding/logo', { method: 'DELETE' }), 'Enterprise logo removed.')

  const max = state?.maxLabelLength ?? 60
  return (
    <section className="adm-branding" aria-labelledby="adm-branding-title">
      <h2 id="adm-branding-title">Branding</h2>
      <p className="muted adm-sub">
        The Woodstack logo and name always stay visible. Add your own installation label and logo to show beside them.
      </p>
      <div className="adm-brand-preview" aria-label="Header preview">
        <WaypointLogotype tone="dark" />
      </div>
      {error && <p className="banner bad">{error}</p>}
      {notice && <p className="banner ok">{notice}</p>}
      <form
        className="adm-brand-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <label htmlFor="adm-instance-label">Installation Label</label>
        <div className="adm-brand-row">
          <input
            id="adm-instance-label"
            type="text"
            value={label}
            maxLength={max}
            placeholder="e.g. Acme Engineering"
            onChange={(event) => setLabel(event.target.value)}
            disabled={busy}
          />
          <button type="button" onClick={() => setLabel(generateInstallationName(label || state?.instanceLabel))} disabled={busy}>
            Generate name
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
          <button type="button" onClick={() => void clear()} disabled={busy || !state?.adminInstanceLabel}>
            Clear
          </button>
        </div>
        <p className="muted adm-hint">
          Up to {max} characters. Clearing returns to the label set by the server environment
          {state?.environmentInstanceLabel ? ' ("' + state.environmentInstanceLabel + '")' : ' (none set)'}.
        </p>
      </form>
      <div className="adm-brand-logo">
        <label htmlFor="adm-instance-logo">Enterprise logo</label>
        <div className="adm-brand-row">
          <input
            id="adm-instance-logo"
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={busy}
            onChange={(event) => void upload(event.target.files?.[0])}
          />
          <button type="button" onClick={() => void removeLogo()} disabled={busy || !state?.hasUploadedLogo}>
            Remove logo
          </button>
        </div>
        <p className="muted adm-hint">PNG, JPEG, WebP, or GIF, up to 2 MB. Shown beside the Woodstack logo.</p>
      </div>
    </section>
  )
}
