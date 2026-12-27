import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api } from './api'
import { messageOf } from './ui'

type ProviderId = 'none' | 'gemini' | 'openai' | 'anthropic' | 'xai' | 'ollama' | 'webhook'

interface ProviderMeta {
  id: ProviderId
  label: string
  defaultModel: string | null
  defaultBaseUrl: string | null
  needsApiKey: boolean
  supportsBaseUrl: boolean
}

interface AiSettings {
  provider: ProviderId
  model: string | null
  baseUrl: string | null
  hasApiKey: boolean
  apiKeyHint: string | null
  enabled: boolean
  envFallback: boolean
  source: 'database' | 'environment' | 'default'
  configured: boolean
  keyUnreadable: boolean
  encryption: { source: string; warning: string | null }
  webhookConfigured: boolean
  providers: ProviderMeta[]
  updatedAt: string | null
}

interface TestResult {
  ok: boolean
  provider: ProviderId
  model: string | null
  latencyMs: number
  error?: string
}

const ORDER: ProviderId[] = ['gemini', 'openai', 'anthropic', 'xai', 'ollama', 'webhook', 'none']

/** Admin-only BYOAI provider settings, shown as a tab inside the AI Connectors dialog. */
export function ByoaiProviderPanel() {
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [provider, setProvider] = useState<ProviderId>('none')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)

  const apply = useCallback((s: AiSettings) => {
    setSettings(s)
    setProvider(s.provider)
    const meta = s.providers.find((p) => p.id === s.provider)
    setModel(s.model && s.model !== meta?.defaultModel ? s.model : '')
    setBaseUrl(s.provider === 'ollama' && s.baseUrl && s.baseUrl !== meta?.defaultBaseUrl ? s.baseUrl : '')
    setApiKey('')
    setClearKey(false)
  }, [])

  useEffect(() => {
    api<AiSettings>('api/ai/settings')
      .then(apply)
      .catch((err) => setError(messageOf(err)))
  }, [apply])

  const meta = settings?.providers.find((p) => p.id === provider)
  const direct = provider === 'gemini' || provider === 'openai' || provider === 'anthropic' || provider === 'xai' || provider === 'ollama'
  const savedKeyForProvider = !!settings?.hasApiKey && settings.provider === provider && !clearKey

  const draft = () => {
    const body: Record<string, unknown> = { provider }
    if (direct) body.model = model.trim()
    if (provider === 'ollama') body.baseUrl = baseUrl.trim()
    if (apiKey.trim()) body.apiKey = apiKey.trim()
    return body
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      const body = draft()
      if (clearKey && !apiKey.trim()) body.clearApiKey = true
      const res = await api<AiSettings>('api/ai/settings', { method: 'PUT', body: JSON.stringify(body) })
      apply(res)
      setSaved('Settings saved.')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const runTest = async () => {
    setTesting(true)
    setTest(null)
    setError(null)
    try {
      const res = await api<TestResult>('api/ai/settings/test', { method: 'POST', body: JSON.stringify(draft()) })
      setTest(res)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setTesting(false)
    }
  }

  if (!settings) {
    return (
      <div className="ai-connectors">
        {error ? (
          <p className="ai-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">Loading AI provider settings…</p>
        )}
      </div>
    )
  }

  const labelOf = (id: ProviderId) => settings.providers.find((p) => p.id === id)?.label ?? id
  const options = ORDER.map((id) => settings.providers.find((p) => p.id === id)).filter((p): p is ProviderMeta => !!p)

  return (
    <div className="ai-connectors byoai">
      <p className="muted">
        Bring your own AI: run the built-in <strong>AI Project Builder</strong> on your workspace&apos;s own AI account. Prompts go straight
        from this server to the provider you choose, the compute is billed to your own account, and Woodstack adds no AI markup.
      </p>

      <form className="byoai-form" onSubmit={(e) => void save(e)}>
        <label className="field">
          <span className="field-label">Provider</span>
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as ProviderId)
              setModel('')
              setBaseUrl('')
              setTest(null)
              setSaved(null)
            }}
          >
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === 'none' ? 'Off' : p.label}
              </option>
            ))}
          </select>
        </label>

        {direct && (
          <label className="field">
            <span className="field-label">Model</span>
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={meta?.defaultModel ?? ''} maxLength={200} />
          </label>
        )}

        {provider === 'ollama' && (
          <label className="field">
            <span className="field-label">Base URL</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={meta?.defaultBaseUrl ?? 'http://127.0.0.1:11434/v1'}
              maxLength={500}
            />
            <span className="muted ai-hint">The OpenAI-compatible API root. Woodstack calls the base URL plus /chat/completions.</span>
          </label>
        )}

        {direct && (
          <label className="field">
            <span className="field-label">API key{provider === 'ollama' ? ' (optional)' : ''}</span>
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value)
                if (e.target.value) setClearKey(false)
              }}
              placeholder={savedKeyForProvider ? ('Saved key ' + (settings.apiKeyHint ?? '')).trim() : 'Paste API key'}
              maxLength={1000}
            />
            <span className="muted ai-hint">
              {savedKeyForProvider
                ? 'A key is saved (' + (settings.apiKeyHint ?? 'hidden') + '). Leave this blank to keep it.'
                : settings.hasApiKey && settings.provider !== provider
                  ? 'The saved key belongs to the previously selected provider. Enter a key for this one.'
                  : 'Stored encrypted on this server and never shown again.'}
            </span>
          </label>
        )}

        {direct && settings.hasApiKey && settings.provider === provider && (
          <label className="byoai-clear">
            <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
            <span>Clear saved key when saving</span>
          </label>
        )}

        {provider === 'webhook' && (
          <p className="muted">
            Custom webhook: prompts are sent to the signed webhook runner configured with WAYPOINT_AI_WEBHOOK_URL and
            WAYPOINT_AI_WEBHOOK_SECRET.{' '}
            {settings.webhookConfigured ? 'The webhook is configured.' : 'The webhook is not configured on this server yet.'}
          </p>
        )}

        <div className="byoai-actions">
          {(direct || provider === 'webhook') && (
            <button type="button" onClick={() => void runTest()} disabled={testing || busy}>
              {testing ? 'Testing…' : 'Test Connection'}
            </button>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </form>

      {test && (
        <p className={test.ok ? 'banner ok byoai-test' : 'banner bad byoai-test'} role="status">
          {test.ok
            ? 'Connection OK: ' + labelOf(test.provider) + (test.model ? ' · ' + test.model : '') + ' (' + test.latencyMs + ' ms)'
            : 'Connection failed: ' + (test.error ?? 'unknown error')}
        </p>
      )}
      {saved && (
        <p className="banner ok" role="status">
          {saved}
        </p>
      )}
      {error && (
        <p className="ai-error" role="alert">
          {error}
        </p>
      )}

      <section className="byoai-status">
        <h3>Current status</h3>
        <p className="muted">
          Active provider: <strong>{labelOf(settings.provider)}</strong>
          {settings.model ? ' · ' + settings.model : ''} ·{' '}
          {settings.configured ? 'ready for the AI Project Builder' : 'not ready'}
          {settings.envFallback ? ' (from environment variables)' : ''}
        </p>
        {settings.keyUnreadable && (
          <p className="ai-error">The saved API key could not be decrypted. Save it again, and check WAYPOINT_ENCRYPTION_KEY.</p>
        )}
        {settings.encryption.warning && <p className="muted ai-hint">{settings.encryption.warning}</p>}
      </section>
    </div>
  )
}
