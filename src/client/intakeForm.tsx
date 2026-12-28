import { useEffect, useState, type FormEvent } from 'react'
import { brandTitle, getBranding } from '../shared/branding'
import type { BoardIntakeForm, CustomFieldDef, CustomFieldValue, List, PublicIntakeForm } from '../shared/types'
import { api, href } from './api'
import { WaypointLogotype } from './logotype'
import { Dialog, messageOf } from './ui'

export function PublicIntakeFormPage({ slug }: { slug: string }) {
  const [form, setForm] = useState<PublicIntakeForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueAt, setDueAt] = useState('')
  const [customValues, setCustomValues] = useState<Record<string, CustomFieldValue>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [submitted, setSubmitted] = useState<{ cardNumber: number } | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadError('')
    fetch(href(`api/public/intake/${encodeURIComponent(slug)}`), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { form?: PublicIntakeForm; message?: string }
        if (!res.ok || !data.form) throw new Error(data.message || 'This intake form is not available.')
        if (!alive) return
        setForm(data.form)
        document.title = `${data.form.title} · ${brandTitle(getBranding())}`
      })
      .catch((err) => {
        if (!alive) return
        setLoadError(messageOf(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [slug])

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setSubmitError('Please add a short title so the team knows what your request is about.')
      return
    }
    setSubmitting(true)
    setSubmitError('')
    try {
      const res = await fetch(href(`api/public/intake/${encodeURIComponent(slug)}`), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          dueAt: form?.allowDueDate && dueAt ? dueAt : undefined,
          customValues,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; cardNumber?: number; message?: string }
      if (!res.ok || !data.ok) throw new Error(data.message || 'Could not submit form.')
      setSubmitted({ cardNumber: data.cardNumber ?? 0 })
    } catch (err) {
      setSubmitError(messageOf(err))
    } finally {
      setSubmitting(false)
    }
  }

  const resetForm = () => {
    setTitle('')
    setDescription('')
    setDueAt('')
    setCustomValues({})
    setSubmitError('')
    setSubmitted(null)
  }

  return (
    <div className="gate intake-page">
      <WaypointLogotype variant="stacked" tone="light" className="gate-logotype" />
      <div className="gate-card intake-card">
        {loading && <p>Loading form…</p>}
        {!loading && loadError && (
          <>
            <h1>This form isn't available</h1>
            <p className="banner bad">{loadError}</p>
          </>
        )}
        {!loading && form && submitted && (
          <div className="intake-success">
            <h1>Thanks, your request was sent</h1>
            <p>
              Your submission was received and added to <strong>{form.title}</strong>
              {submitted.cardNumber > 0 ? ` as card #${submitted.cardNumber}` : ''}. The team will review it from here.
              You can close this page now.
            </p>
            <button type="button" className="primary" onClick={resetForm}>
              Submit another request
            </button>
          </div>
        )}
        {!loading && form && !submitted && (
          <form onSubmit={onSubmit} className="intake-form">
            <h1>{form.title}</h1>
            <p className="intake-lead">Fill out this form to send your request. You don't need an account or a login.</p>
            {form.description && <p className="intake-desc">{form.description}</p>}
            {submitError && <p className="banner bad">{submitError}</p>}

            <label className="field">
              <span>Title *</span>
              <input
                type="text"
                required
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="A short summary of what you need"
              />
            </label>

            <label className="field">
              <span>Details</span>
              <textarea
                rows={4}
                maxLength={5000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add any details, links, or context that will help the team"
              />
            </label>

            {form.allowDueDate && (
              <label className="field">
                <span>Requested due date</span>
                <input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
              </label>
            )}

            {form.fields.map((cf) => {
              const val = customValues[cf.id]
              if (cf.fieldType === 'checkbox') {
                return (
                  <label key={cf.id} className="field field-check">
                    <input
                      type="checkbox"
                      checked={val === true}
                      onChange={(e) => setCustomValues((prev) => ({ ...prev, [cf.id]: e.target.checked }))}
                    />
                    <span>{cf.name}</span>
                  </label>
                )
              }
              if (cf.fieldType === 'select' && cf.options.length > 0) {
                return (
                  <label key={cf.id} className="field">
                    <span>{cf.name}</span>
                    <select
                      value={typeof val === 'string' ? val : ''}
                      onChange={(e) => setCustomValues((prev) => ({ ...prev, [cf.id]: e.target.value || null }))}
                    >
                      <option value="">Select…</option>
                      {cf.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              }
              return (
                <label key={cf.id} className="field">
                  <span>{cf.name}</span>
                  <input
                    type={cf.fieldType === 'number' ? 'number' : cf.fieldType === 'date' ? 'date' : cf.fieldType === 'url' ? 'url' : 'text'}
                    value={typeof val === 'string' || typeof val === 'number' ? String(val) : ''}
                    onChange={(e) => setCustomValues((prev) => ({ ...prev, [cf.id]: e.target.value }))}
                  />
                </label>
              )
            })}

            <div className="intake-actions">
              <button type="submit" className="primary" disabled={submitting}>
                {submitting ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export function IntakeFormModal({
  boardId,
  lists,
  customFields,
  onClose,
}: {
  boardId: string
  lists: List[]
  customFields: CustomFieldDef[]
  onClose: () => void
}) {
  const openLists = lists.filter((l) => !l.archivedAt)
  const selectableFields = customFields.filter((cf) => cf.fieldType !== 'people')
  const [form, setForm] = useState<BoardIntakeForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    api<{ form: BoardIntakeForm }>(`api/boards/${encodeURIComponent(boardId)}/intake-form`)
      .then((res) => {
        if (!alive) return
        setForm(res.form)
      })
      .catch((err) => {
        if (!alive) return
        setError(messageOf(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [boardId])

  const publicUrl = form ? new URL(href(`intake/${encodeURIComponent(form.slug)}`), location.origin).toString() : ''

  const save = async (patch?: Partial<BoardIntakeForm> & { regenerateSlug?: boolean }) => {
    if (!form) return
    setSaving(true)
    setError('')
    try {
      const next = { ...form, ...patch }
      const res = await api<{ form: BoardIntakeForm }>(`api/boards/${encodeURIComponent(boardId)}/intake-form`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: next.enabled,
          targetListId: next.targetListId,
          title: next.title,
          description: next.description,
          allowDueDate: next.allowDueDate,
          fieldIds: next.fieldIds,
          slug: patch?.regenerateSlug ? undefined : next.slug,
          regenerateSlug: patch?.regenerateSlug === true,
        }),
      })
      setForm(res.form)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  const copyLink = async () => {
    if (!publicUrl) return
    try {
      await navigator.clipboard.writeText(publicUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Copy failed — select and copy the URL manually.')
    }
  }

  const toggleField = (fieldId: string) => {
    if (!form) return
    const exists = form.fieldIds.includes(fieldId)
    const fieldIds = exists ? form.fieldIds.filter((id) => id !== fieldId) : [...form.fieldIds, fieldId]
    setForm({ ...form, fieldIds })
  }

  return (
    <Dialog title="Public Intake Form" onClose={onClose}>
      <p className="intake-intro">
        Create a shareable web form link so customers, vendors, or people outside your workspace can submit requests
        without logging in. Each submission creates a new card in the list you pick below; the rest of your board stays
        private.
      </p>

      {loading && <p>Loading intake form settings…</p>}
      {error && <p className="banner bad">{error}</p>}

      {!loading && form && (
        <div className="intake-modal-body">
          <div className="intake-check-block">
            <label className="field-check">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              <span>Enable public intake link</span>
            </label>
            <p className="intake-help">Anyone with the link can submit a new card. Turn off anytime.</p>
          </div>

          {form.enabled && (
            <div className="intake-link-block">
              <span className="field-label" id="intake-link-label">
                Share this link with customers or embed it on your site
              </span>
              <div className="intake-link-row">
                <input type="text" readOnly value={publicUrl} aria-labelledby="intake-link-label" />
                <button type="button" className="ghost" onClick={() => void copyLink()}>
                  {copied ? 'Copied' : 'Copy link'}
                </button>
                <a className="ghost intake-open-link" href={publicUrl} target="_blank" rel="noopener noreferrer">
                  Open form
                </a>
              </div>
              <p className="intake-help">Save the form after turning it on so the link starts accepting submissions.</p>
            </div>
          )}

          <label className="field">
            <span>Form title</span>
            <input
              type="text"
              maxLength={160}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Heading shown at the top of the public form"
            />
          </label>

          <label className="field">
            <span>Description</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Tell submitters what to include (shown at the top of the public form)."
            />
          </label>

          <label className="field">
            <span>Target list</span>
            <select
              value={form.targetListId ?? ''}
              onChange={(e) => setForm({ ...form, targetListId: e.target.value || null })}
            >
              {openLists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </select>
            <span className="intake-help">New submissions are added as cards at the bottom of this list.</span>
          </label>

          <label className="field-check">
            <input
              type="checkbox"
              checked={form.allowDueDate}
              onChange={(e) => setForm({ ...form, allowDueDate: e.target.checked })}
            />
            <span>Let submitters pick a requested due date</span>
          </label>

          {selectableFields.length > 0 && (
            <fieldset className="field intake-fieldset">
              <legend>Custom fields to show on the form</legend>
              <p className="intake-help">Checked fields appear on the public form so submitters can fill them in.</p>
              <div className="intake-field-list">
                {selectableFields.map((cf) => (
                  <label key={cf.id} className="field-check">
                    <input
                      type="checkbox"
                      checked={form.fieldIds.includes(cf.id)}
                      onChange={() => toggleField(cf.id)}
                    />
                    <span>
                      {cf.name} <small>({cf.fieldType})</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="intake-modal-foot">
            <span className="muted">Submissions received: {form.submitCount}</span>
            <div className="intake-modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={saving}
                title="Invalidates the old link and generates a new URL."
                onClick={() => void save({ regenerateSlug: true })}
              >
                Regenerate link
              </button>
              <button type="button" className="primary" disabled={saving} onClick={() => void save()}>
                {saving ? 'Saving…' : 'Save form'}
              </button>
            </div>
          </div>
          <p className="intake-help intake-regen-note">
            Regenerate link: invalidates the old link and generates a new URL. Anyone using the old link will no longer be
            able to submit.
          </p>
        </div>
      )}
    </Dialog>
  )
}
