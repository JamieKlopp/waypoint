import { getBranding } from '../shared/branding'
const appName = () => getBranding().appName
import { useMemo, useState } from 'react'
import { Dialog } from './ui'
import { api } from './api'
import { BOARD_THEME_KEYS, BOARD_THEMES } from '../shared/palette'
import {
  THEME_PRESET_TOKENS,
  THEME_TOKEN_KEYS,
  THEME_TOKEN_LABELS,
  isDarkTokens,
  themeTokenStyle,
  type CustomTheme,
  type ThemeTokenKey,
  type ThemeTokens,
} from '../shared/customTheme'

const HEX = /^#[0-9a-fA-F]{6}$/

function MiniBoard({ tokens, name }: { tokens: ThemeTokens; name: string }) {
  const style = themeTokenStyle(tokens) as React.CSSProperties
  return (
    <div
      className="theme-mini"
      data-theme="custom"
      data-theme-dark={isDarkTokens(tokens) ? 'true' : undefined}
      style={{ ...style, background: tokens.bg, color: tokens.text, borderColor: tokens.border }}
      aria-label="Live preview"
    >
      <div className="theme-mini-top" style={{ background: tokens.topbar, color: tokens['topbar-text'] }}>
        <span className="theme-mini-logo">{appName()}</span>
        <span className="theme-mini-pill" style={{ background: tokens['topbar-accent'], color: tokens['topbar-accent-text'] }}>
          Boards
        </span>
      </div>
      <div className="theme-mini-head" style={{ background: tokens.head }}>
        <span className="theme-mini-tick" style={{ background: tokens.tick }} />
        <strong>{name.trim() || 'Untitled theme'}</strong>
        <span style={{ color: tokens.muted }}>Muted text</span>
      </div>
      <div className="theme-mini-lists">
        {['To do', 'Doing'].map((list, i) => (
          <div key={list} className="theme-mini-list" style={{ background: tokens.list, borderColor: tokens.border }}>
            <div className="theme-mini-list-title">{list}</div>
            <div className="theme-mini-card" style={{ background: tokens.card, borderColor: i === 0 ? tokens.accent : tokens.border }}>
              Sample card
            </div>
            <div className="theme-mini-card" style={{ background: tokens.card, borderColor: tokens.border }}>
              <a href="#preview" onClick={(e) => e.preventDefault()} style={{ color: tokens.link }}>
                A link
              </a>
            </div>
          </div>
        ))}
        <div className="theme-mini-modal" style={{ background: tokens.modal, borderTopColor: tokens.accent, borderColor: tokens.border }}>
          <div>Card window</div>
          <div className="theme-mini-input" style={{ background: tokens.input, borderColor: tokens['line-strong'], color: tokens.text }}>
            Input
          </div>
          <span className="theme-mini-btn" style={{ background: tokens.accent, color: tokens['accent-text'] }}>
            Save
          </span>
          <span className="theme-mini-btn ghost" style={{ background: tokens.hover, color: tokens.text }}>
            Hover
          </span>
        </div>
      </div>
      <div className="theme-mini-cal">
        <span style={{ background: tokens.weekend, borderColor: tokens.border }}>Weekend</span>
        <span style={{ background: tokens.out, borderColor: tokens.border, color: tokens.muted }}>Other month</span>
        <span style={{ background: tokens.today, borderColor: tokens.border }}>Today</span>
        <span style={{ background: tokens['surface-2'], borderColor: tokens.border }}>Secondary</span>
        <span style={{ background: tokens['accent-soft'], borderColor: tokens.border }}>Soft accent</span>
      </div>
    </div>
  )
}

/**
 * Design window for custom themes: name, start from a preset, one color picker plus hex field per theme color,
 * and a live mini-board preview.
 */
export function ThemeDesigner({
  editing,
  startFrom,
  thumbnailTokens,
  backgroundTokens,
  canApply,
  onClose,
  onSaved,
}: {
  /** Existing custom theme being edited, or null to design a new one. */
  editing: CustomTheme | null
  /** Preset key or custom theme key to start a new theme from. */
  startFrom?: string
  /** Palette drawn from the current board's thumbnail, offered as "From board thumbnail" when available. */
  thumbnailTokens?: ThemeTokens | null
  /** Palette drawn from the current board's background image, offered as "From board background" when available. */
  backgroundTokens?: ThemeTokens | null
  /** Whether "Save & Apply" can apply to the current board (board admins). */
  canApply: boolean
  onClose: () => void
  onSaved: (theme: CustomTheme, apply: boolean) => Promise<void> | void
}) {
  const initialPreset =
    startFrom === 'thumbnail' && thumbnailTokens
      ? 'thumbnail'
      : startFrom === 'background' && backgroundTokens
        ? 'background'
        : startFrom && THEME_PRESET_TOKENS[startFrom]
          ? startFrom
          : 'default'
  const [name, setName] = useState(editing ? editing.name : '')
  const [tokens, setTokens] = useState<ThemeTokens>({
    ...(editing
      ? editing.tokens
      : initialPreset === 'thumbnail' && thumbnailTokens
        ? thumbnailTokens
        : initialPreset === 'background' && backgroundTokens
          ? backgroundTokens
          : THEME_PRESET_TOKENS[initialPreset]),
  })
  const [drafts, setDrafts] = useState<Partial<Record<ThemeTokenKey, string>>>({})
  const [preset, setPreset] = useState(initialPreset)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const invalid = useMemo(
    () => THEME_TOKEN_KEYS.filter((k) => drafts[k] !== undefined && !HEX.test(drafts[k]!.trim())),
    [drafts],
  )

  function setColor(key: ThemeTokenKey, value: string) {
    setTokens((t) => ({ ...t, [key]: value.toLowerCase() }))
  }

  function applyPreset(key: string) {
    setPreset(key)
    const next =
      key === 'thumbnail' ? thumbnailTokens ?? undefined : key === 'background' ? backgroundTokens ?? undefined : THEME_PRESET_TOKENS[key]
    if (next) {
      setTokens({ ...next })
      setDrafts({})
    }
  }

  async function save(apply: boolean) {
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Give the theme a name.')
      return
    }
    if (invalid.length) {
      setError('Colors must be #rrggbb, for example #fcbd56. Check: ' + invalid.map((k) => THEME_TOKEN_LABELS[k]).join(', '))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const saved = editing
        ? await api<CustomTheme>('api/themes/custom/' + encodeURIComponent(editing.id), {
            method: 'PATCH',
            body: JSON.stringify({ name: trimmed, tokens }),
          })
        : await api<CustomTheme>('api/themes/custom', { method: 'POST', body: JSON.stringify({ name: trimmed, tokens }) })
      await onSaved(saved, apply)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The theme could not be saved')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={editing ? 'Edit custom theme' : 'Design custom theme'} onClose={onClose} wide>
      <div className="theme-designer">
        <div className="theme-designer-fields">
          <label className="field">
            <span className="field-label">Theme name</span>
            <input
              value={name}
              maxLength={60}
              autoFocus
              placeholder="e.g. Shop Floor"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Start from preset</span>
            <select value={preset} onChange={(e) => applyPreset(e.target.value)}>
              {BOARD_THEME_KEYS.map((key) => (
                <option key={key} value={key}>
                  {BOARD_THEMES[key].name}
                </option>
              ))}
              {thumbnailTokens && <option value="thumbnail">From board thumbnail</option>}
              {backgroundTokens && <option value="background">From board background</option>}
            </select>
          </label>
          <div className="theme-designer-colors">
            {THEME_TOKEN_KEYS.map((key) => {
              const draft = drafts[key]
              const shown = draft ?? tokens[key]
              const bad = draft !== undefined && !HEX.test(draft.trim())
              return (
                <div key={key} className="theme-color-row">
                  <label htmlFor={'theme-color-' + key}>{THEME_TOKEN_LABELS[key]}</label>
                  <input
                    id={'theme-color-' + key}
                    type="color"
                    value={tokens[key]}
                    aria-label={THEME_TOKEN_LABELS[key] + ' color picker'}
                    onChange={(e) => {
                      setColor(key, e.target.value)
                      setDrafts((d) => ({ ...d, [key]: undefined }))
                    }}
                  />
                  <input
                    className={bad ? 'theme-hex bad' : 'theme-hex'}
                    value={shown}
                    spellCheck={false}
                    maxLength={7}
                    aria-label={THEME_TOKEN_LABELS[key] + ' hex value'}
                    aria-invalid={bad || undefined}
                    onChange={(e) => {
                      let v = e.target.value.trim()
                      if (v && !v.startsWith('#')) v = '#' + v
                      setDrafts((d) => ({ ...d, [key]: v }))
                      if (HEX.test(v)) setColor(key, v)
                    }}
                    onBlur={() => {
                      if (!bad) setDrafts((d) => ({ ...d, [key]: undefined }))
                    }}
                  />
                </div>
              )
            })}
          </div>
        </div>
        <div className="theme-designer-preview">
          <span className="field-label">Live preview</span>
          <MiniBoard tokens={tokens} name={name} />
        </div>
      </div>
      {error && (
        <p className="banner bad" role="alert">
          {error}
        </p>
      )}
      <div className="theme-designer-actions">
        {canApply && (
          <button type="button" className="primary" disabled={busy} onClick={() => void save(true)}>
            Save & Apply
          </button>
        )}
        <button type="button" className={canApply ? 'ghost' : 'primary'} disabled={busy} onClick={() => void save(false)}>
          {canApply ? 'Save only' : 'Save'}
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  )
}
