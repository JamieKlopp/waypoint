import { envGet } from '../config'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import type { Ctx } from '../context'
import { badRequest } from '../util/errors'
import { resolveAiPmWebhookConfig } from './aiPm'

/**
 * BYOAI (Bring Your Own AI) provider adapters and settings.
 *
 * Workspace admins can point Waypoint's built-in AI Project Builder at their own AI account:
 * Google Gemini, OpenAI, Anthropic, xAI (Grok), a local Ollama / OpenAI-compatible server, or the
 * existing signed webhook runner. Calls use the platform fetch and node:crypto only.
 */

export type AiProviderId = 'none' | 'gemini' | 'openai' | 'anthropic' | 'xai' | 'ollama' | 'webhook'
export type DirectAiProviderId = 'gemini' | 'openai' | 'anthropic' | 'xai' | 'ollama'

export const AI_PROVIDERS: AiProviderId[] = ['none', 'gemini', 'openai', 'anthropic', 'xai', 'ollama', 'webhook']
export const DIRECT_AI_PROVIDERS: DirectAiProviderId[] = ['gemini', 'openai', 'anthropic', 'xai', 'ollama']

export interface AiProviderMeta {
  id: AiProviderId
  label: string
  defaultModel: string | null
  defaultBaseUrl: string | null
  needsApiKey: boolean
  supportsBaseUrl: boolean
}

export const AI_PROVIDER_META: AiProviderMeta[] = [
  { id: 'none', label: 'Off', defaultModel: null, defaultBaseUrl: null, needsApiKey: false, supportsBaseUrl: false },
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-flash',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    needsApiKey: true,
    supportsBaseUrl: false,
  },
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', defaultBaseUrl: 'https://api.openai.com/v1', needsApiKey: true, supportsBaseUrl: false },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4-5',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    needsApiKey: true,
    supportsBaseUrl: false,
  },
  { id: 'xai', label: 'xAI (Grok)', defaultModel: 'grok-3-mini', defaultBaseUrl: 'https://api.x.ai/v1', needsApiKey: true, supportsBaseUrl: false },
  {
    id: 'ollama',
    label: 'Ollama / OpenAI-compatible (local)',
    defaultModel: 'llama3.2',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    needsApiKey: false,
    supportsBaseUrl: true,
  },
  { id: 'webhook', label: 'Custom webhook', defaultModel: null, defaultBaseUrl: null, needsApiKey: false, supportsBaseUrl: false },
]

export function providerMeta(id: AiProviderId): AiProviderMeta {
  return AI_PROVIDER_META.find((m) => m.id === id) ?? AI_PROVIDER_META[0]
}

export function isDirectProvider(id: string | null | undefined): id is DirectAiProviderId {
  return !!id && (DIRECT_AI_PROVIDERS as string[]).includes(id)
}

// ---------------------------------------------------------------------------
// Encryption at rest (AES-256-GCM)
// ---------------------------------------------------------------------------

const DEV_FALLBACK_SECRET = 'waypoint-development-only-ai-key-encryption'
const KDF_SALT = 'waypoint.ai_provider_settings.v1'
let warnedFallback = false
const derivedKeys = new Map<string, Buffer>()

export interface EncryptionSecretInfo {
  source: 'WOODSTACK_ENCRYPTION_KEY' | 'WOODSTACK_SESSION_SECRET' | 'WAYPOINT_ENCRYPTION_KEY' | 'WAYPOINT_SESSION_SECRET' | 'dev-fallback'
  warning: string | null
}

export function encryptionSecretInfo(env: NodeJS.ProcessEnv = process.env): EncryptionSecretInfo {
  if ((env.WOODSTACK_ENCRYPTION_KEY ?? '').trim()) return { source: 'WOODSTACK_ENCRYPTION_KEY', warning: null }
  if ((env.WAYPOINT_ENCRYPTION_KEY ?? '').trim()) return { source: 'WAYPOINT_ENCRYPTION_KEY', warning: null }
  if ((env.WOODSTACK_SESSION_SECRET ?? '').trim()) return { source: 'WOODSTACK_SESSION_SECRET', warning: null }
  if ((env.WAYPOINT_SESSION_SECRET ?? '').trim()) return { source: 'WAYPOINT_SESSION_SECRET', warning: null }
  return {
    source: 'dev-fallback',
    warning:
      'Neither WAYPOINT_ENCRYPTION_KEY nor WAYPOINT_SESSION_SECRET is set, so saved AI API keys are encrypted with a built-in development key. Set WAYPOINT_ENCRYPTION_KEY before saving real keys.',
  }
}

function encryptionKey(env: NodeJS.ProcessEnv): Buffer {
  const info = encryptionSecretInfo(env)
  let secret: string
  if (info.source === 'WOODSTACK_ENCRYPTION_KEY') secret = env.WOODSTACK_ENCRYPTION_KEY!.trim()
  else if (info.source === 'WAYPOINT_ENCRYPTION_KEY') secret = env.WAYPOINT_ENCRYPTION_KEY!.trim()
  else if (info.source === 'WOODSTACK_SESSION_SECRET') secret = env.WOODSTACK_SESSION_SECRET!.trim()
  else if (info.source === 'WAYPOINT_SESSION_SECRET') secret = env.WAYPOINT_SESSION_SECRET!.trim()
  else {
    secret = DEV_FALLBACK_SECRET
    if (!warnedFallback) {
      warnedFallback = true
      console.warn('[waypoint] ' + info.warning)
    }
  }
  const cached = derivedKeys.get(secret)
  if (cached) return cached
  const key = scryptSync(secret, KDF_SALT, 32)
  derivedKeys.set(secret, key)
  return key
}

/** Encrypts a secret as "v1.<iv>.<tag>.<ciphertext>" (base64url parts). */
export function encryptSecret(plain: string, env: NodeJS.ProcessEnv = process.env): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(env), iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.')
}

/** Decrypts a value produced by encryptSecret. Returns null if it cannot be decrypted (for example after the key changed). */
export function decryptSecret(enc: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!enc) return null
  const parts = enc.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(env), Buffer.from(parts[1], 'base64url'))
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export function apiKeyHint(key: string): string {
  const k = key.trim()
  return k.length > 4 ? '…' + k.slice(-4) : '…'
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

interface SettingsRow {
  id: string
  provider: string
  model: string | null
  base_url: string | null
  api_key_enc: string | null
  api_key_hint: string | null
  enabled: number
  updated_at: string
  updated_by: string | null
}

export interface ResolvedAiProvider {
  provider: AiProviderId
  model: string | null
  baseUrl: string | null
  apiKey: string | null
  enabled: boolean
  source: 'database' | 'environment' | 'default'
  /** True when a direct provider is active and ready (has a key when one is required). */
  ready: boolean
  keyUnreadable: boolean
}

function readRow(ctx: Ctx): SettingsRow | null {
  return ctx.db.get<SettingsRow>("SELECT * FROM ai_provider_settings WHERE id = 'default'") ?? null
}

/** Accepts only http(s) URLs without credentials, query strings, or fragments. Returns the URL without a trailing slash. */
export function normalizeBaseUrl(raw: unknown): string {
  const s = String(raw ?? '').trim()
  let url: URL
  try {
    url = new URL(s)
  } catch {
    throw badRequest('Base URL must be a full http:// or https:// URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('Base URL must use http:// or https://')
  if (url.username || url.password) throw badRequest('Base URL must not contain credentials')
  if (url.search || url.hash) throw badRequest('Base URL must not contain a query string or fragment')
  return (url.origin + url.pathname).replace(/\/+$/, '')
}

function cleanModel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  const s = String(raw).trim()
  if (!s) return null
  if (s.length > 200 || !/^[A-Za-z0-9._:\/@+-]+$/.test(s)) throw badRequest('Model name contains unsupported characters')
  return s
}

function envProvider(env: NodeJS.ProcessEnv): AiProviderId | null {
  const raw = (envGet(env, 'AI_PROVIDER') ?? '').trim().toLowerCase()
  if (!raw) return null
  return (AI_PROVIDERS as string[]).includes(raw) ? (raw as AiProviderId) : null
}

function directReady(provider: AiProviderId, apiKey: string | null, enabled: boolean, keyUnreadable: boolean): boolean {
  if (!enabled || !isDirectProvider(provider)) return false
  if (keyUnreadable) return false
  if (provider === 'ollama') return true
  return !!apiKey
}

/** Resolves the active provider: the saved database row wins; otherwise environment variables; otherwise the webhook if configured. */
export function resolveAiProvider(ctx: Ctx, env: NodeJS.ProcessEnv = process.env): ResolvedAiProvider {
  const row = readRow(ctx)
  if (row) {
    const provider = (AI_PROVIDERS as string[]).includes(row.provider) ? (row.provider as AiProviderId) : 'none'
    const enabled = !!row.enabled && provider !== 'none'
    const apiKey = row.api_key_enc ? decryptSecret(row.api_key_enc, env) : null
    const keyUnreadable = !!row.api_key_enc && apiKey === null
    const meta = providerMeta(provider)
    return {
      provider,
      model: row.model || meta.defaultModel,
      baseUrl: row.base_url || meta.defaultBaseUrl,
      apiKey,
      enabled,
      source: 'database',
      ready: directReady(provider, apiKey, enabled, keyUnreadable),
      keyUnreadable,
    }
  }
  const fromEnv = envProvider(env)
  if (fromEnv) {
    const meta = providerMeta(fromEnv)
    const apiKey = (envGet(env, 'AI_API_KEY') ?? '').trim() || null
    let baseUrl = meta.defaultBaseUrl
    const envBase = (envGet(env, 'AI_BASE_URL') ?? '').trim()
    if (envBase && fromEnv === 'ollama') {
      try {
        baseUrl = normalizeBaseUrl(envBase)
      } catch {
        baseUrl = meta.defaultBaseUrl
      }
    }
    let model = meta.defaultModel
    try {
      model = cleanModel(envGet(env, 'AI_MODEL')) ?? meta.defaultModel
    } catch {
      model = meta.defaultModel
    }
    const enabled = fromEnv !== 'none'
    return {
      provider: fromEnv,
      model,
      baseUrl,
      apiKey,
      enabled,
      source: 'environment',
      ready: directReady(fromEnv, apiKey, enabled, false),
      keyUnreadable: false,
    }
  }
  if (resolveAiPmWebhookConfig(env)) {
    return { provider: 'webhook', model: null, baseUrl: null, apiKey: null, enabled: true, source: 'environment', ready: false, keyUnreadable: false }
  }
  return { provider: 'none', model: null, baseUrl: null, apiKey: null, enabled: false, source: 'default', ready: false, keyUnreadable: false }
}

export interface AiSettingsView {
  provider: AiProviderId
  model: string | null
  baseUrl: string | null
  hasApiKey: boolean
  apiKeyHint: string | null
  enabled: boolean
  envFallback: boolean
  source: ResolvedAiProvider['source']
  configured: boolean
  keyUnreadable: boolean
  encryption: EncryptionSecretInfo
  webhookConfigured: boolean
  providers: AiProviderMeta[]
  updatedAt: string | null
}

/** Sanitized settings for admins. Never includes the raw key or its ciphertext. */
export function getAiSettingsView(ctx: Ctx, env: NodeJS.ProcessEnv = process.env): AiSettingsView {
  const row = readRow(ctx)
  const resolved = resolveAiProvider(ctx, env)
  const webhookConfigured = !!resolveAiPmWebhookConfig(env)
  const configured =
    resolved.ready || (resolved.provider === 'webhook' && resolved.enabled && webhookConfigured)
  return {
    provider: resolved.provider,
    model: resolved.model,
    baseUrl: resolved.baseUrl,
    hasApiKey: row ? !!row.api_key_enc : !!resolved.apiKey,
    apiKeyHint: row ? row.api_key_hint : resolved.apiKey ? apiKeyHint(resolved.apiKey) : null,
    enabled: resolved.enabled,
    envFallback: !row && resolved.source === 'environment',
    source: resolved.source,
    configured,
    keyUnreadable: resolved.keyUnreadable,
    encryption: encryptionSecretInfo(env),
    webhookConfigured,
    providers: AI_PROVIDER_META,
    updatedAt: row?.updated_at ?? null,
  }
}

/** Minimal status any signed-in user may see, so the AI Project Builder knows whether AI is ready. */
export function getAiStatus(ctx: Ctx, env: NodeJS.ProcessEnv = process.env): { configured: boolean; provider: AiProviderId } {
  const view = getAiSettingsView(ctx, env)
  return { configured: view.configured, provider: view.provider }
}

export interface AiSettingsInput {
  provider?: unknown
  model?: unknown
  baseUrl?: unknown
  apiKey?: unknown
  clearApiKey?: unknown
  enabled?: unknown
}

export function saveAiSettings(ctx: Ctx, memberId: string, input: AiSettingsInput, env: NodeJS.ProcessEnv = process.env): AiSettingsView {
  const existing = readRow(ctx)
  const resolvedBefore = resolveAiProvider(ctx, env)

  let provider: AiProviderId
  if (input.provider === undefined) provider = existing ? (existing.provider as AiProviderId) : resolvedBefore.provider
  else {
    const p = String(input.provider).trim().toLowerCase()
    if (!(AI_PROVIDERS as string[]).includes(p)) {
      throw badRequest('provider must be one of: ' + AI_PROVIDERS.join(', '))
    }
    provider = p as AiProviderId
  }

  const providerChanged = !existing || existing.provider !== provider
  let model: string | null
  if (input.model !== undefined) model = cleanModel(input.model)
  else model = providerChanged ? null : existing?.model ?? null

  let baseUrl: string | null
  if (input.baseUrl !== undefined) {
    const raw = input.baseUrl === null ? '' : String(input.baseUrl).trim()
    baseUrl = raw ? normalizeBaseUrl(raw) : null
  } else baseUrl = providerChanged && provider !== 'ollama' ? null : existing?.base_url ?? null
  if (provider !== 'ollama') baseUrl = provider === 'webhook' ? null : baseUrl
  if (baseUrl && !providerMeta(provider).supportsBaseUrl && provider !== 'none') {
    // Only Ollama / OpenAI-compatible servers take a custom base URL from settings.
    baseUrl = null
  }

  // A saved key belongs to the provider it was saved for; switching providers drops it unless a new key is supplied.
  const previousProvider = existing ? existing.provider : resolvedBefore.provider
  const switched = previousProvider !== provider
  let apiKeyEnc = switched ? null : existing?.api_key_enc ?? null
  let hint = switched ? null : existing?.api_key_hint ?? null
  if (input.clearApiKey === true) {
    apiKeyEnc = null
    hint = null
  }
  if (input.apiKey !== undefined && input.apiKey !== null && String(input.apiKey).trim() !== '') {
    const key = String(input.apiKey).trim()
    if (key.length > 1000 || /\s/.test(key)) throw badRequest('API key looks invalid')
    apiKeyEnc = encryptSecret(key, env)
    hint = apiKeyHint(key)
  }
  // When there is no saved row yet but an environment key is in use for the same provider, keep using it.
  if (!existing && !apiKeyEnc && resolvedBefore.source === 'environment' && resolvedBefore.provider === provider && resolvedBefore.apiKey) {
    apiKeyEnc = encryptSecret(resolvedBefore.apiKey, env)
    hint = apiKeyHint(resolvedBefore.apiKey)
  }

  let enabled = provider !== 'none'
  if (input.enabled !== undefined) enabled = input.enabled === true && provider !== 'none'

  const at = ctx.now().toISOString()
  ctx.db.run(
    `INSERT INTO ai_provider_settings (id, provider, model, base_url, api_key_enc, api_key_hint, enabled, updated_at, updated_by)
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, model = excluded.model, base_url = excluded.base_url,
       api_key_enc = excluded.api_key_enc, api_key_hint = excluded.api_key_hint, enabled = excluded.enabled,
       updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [provider, model, baseUrl, apiKeyEnc, hint, enabled ? 1 : 0, at, memberId],
  )
  return getAiSettingsView(ctx, env)
}

// ---------------------------------------------------------------------------
// Provider calls
// ---------------------------------------------------------------------------

export interface AiCallOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxTokens?: number
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message)
    this.name = 'AiProviderError'
  }
}

function scrub(text: string, secret: string | null): string {
  let out = text
  if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]')
  return out.replace(/\s+/g, ' ').slice(0, 300)
}

interface Target {
  provider: DirectAiProviderId
  model: string
  baseUrl: string
  apiKey: string | null
}

function target(cfg: { provider: DirectAiProviderId; model?: string | null; baseUrl?: string | null; apiKey?: string | null }): Target {
  const meta = providerMeta(cfg.provider)
  const baseUrl = cfg.provider === 'ollama' && cfg.baseUrl ? normalizeBaseUrl(cfg.baseUrl) : meta.defaultBaseUrl!
  return {
    provider: cfg.provider,
    model: (cfg.model && cfg.model.trim()) || meta.defaultModel!,
    baseUrl,
    apiKey: cfg.apiKey?.trim() || null,
  }
}

async function send(
  url: string,
  init: RequestInit,
  t: Target,
  opts: AiCallOptions,
): Promise<{ status: number; text: string }> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000)
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal })
    const text = await res.text()
    if (!res.ok) {
      let detail = ''
      try {
        const j = JSON.parse(text)
        detail = j?.error?.message ?? j?.error ?? j?.message ?? ''
        if (typeof detail !== 'string') detail = JSON.stringify(detail)
      } catch {
        detail = text
      }
      throw new AiProviderError(
        `${providerMeta(t.provider).label} returned HTTP ${res.status}${detail ? ': ' + scrub(String(detail), t.apiKey) : ''}`,
        res.status,
      )
    }
    return { status: res.status, text }
  } catch (err) {
    if (err instanceof AiProviderError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AiProviderError(`Timed out waiting for ${providerMeta(t.provider).label}`)
    }
    throw new AiProviderError(`Could not reach ${providerMeta(t.provider).label} at ${new URL(url).origin}`)
  } finally {
    clearTimeout(timer)
  }
}

function requireKey(t: Target): string {
  if (!t.apiKey) throw new AiProviderError(`No API key is saved for ${providerMeta(t.provider).label}`)
  return t.apiKey
}

function parseJson(text: string, t: Target): any {
  try {
    return JSON.parse(text)
  } catch {
    throw new AiProviderError(`${providerMeta(t.provider).label} returned a response that is not JSON`)
  }
}

export interface AiGenerateInput {
  provider: DirectAiProviderId
  model?: string | null
  baseUrl?: string | null
  apiKey?: string | null
  system: string
  user: string
}

/** Sends a system + user prompt to the provider and returns the model's text output. */
export async function generateWithProvider(input: AiGenerateInput, opts: AiCallOptions = {}): Promise<string> {
  const t = target(input)
  const maxTokens = opts.maxTokens ?? 8192
  const jsonHeaders = { 'content-type': 'application/json' }

  if (t.provider === 'gemini') {
    const key = requireKey(t)
    const model = t.model.replace(/^models\//, '')
    const url = `${t.baseUrl}/models/${encodeURIComponent(model)}:generateContent`
    const res = await send(
      url,
      {
        method: 'POST',
        headers: { ...jsonHeaders, 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: input.system }] },
          contents: [{ role: 'user', parts: [{ text: input.user }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: maxTokens },
        }),
      },
      t,
      opts,
    )
    const data = parseJson(res.text, t)
    const parts = data?.candidates?.[0]?.content?.parts
    const text = Array.isArray(parts) ? parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : ''
    if (!text) throw new AiProviderError('Google Gemini returned no text' + (data?.candidates?.[0]?.finishReason ? ` (${data.candidates[0].finishReason})` : ''))
    return text
  }

  if (t.provider === 'anthropic') {
    const key = requireKey(t)
    const res = await send(
      `${t.baseUrl}/messages`,
      {
        method: 'POST',
        headers: { ...jsonHeaders, 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: t.model,
          max_tokens: maxTokens,
          system: input.system,
          messages: [{ role: 'user', content: input.user }],
        }),
      },
      t,
      opts,
    )
    const data = parseJson(res.text, t)
    const text = Array.isArray(data?.content)
      ? data.content.map((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
      : ''
    if (!text) throw new AiProviderError('Anthropic returned no text')
    return text
  }

  // OpenAI, xAI, and Ollama / OpenAI-compatible servers share the chat completions format.
  const headers: Record<string, string> = { ...jsonHeaders }
  if (t.apiKey) headers.authorization = 'Bearer ' + t.apiKey
  else if (t.provider !== 'ollama') requireKey(t)
  const body: Record<string, unknown> = {
    model: t.model,
    messages: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.user },
    ],
    stream: false,
  }
  if (t.provider !== 'ollama') body.response_format = { type: 'json_object' }
  else body.response_format = { type: 'json_object' }
  const res = await send(`${t.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, t, opts)
  const data = parseJson(res.text, t)
  const content = data?.choices?.[0]?.message?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('')
        : ''
  if (!text) throw new AiProviderError(`${providerMeta(t.provider).label} returned no text`)
  return text
}

export interface AiTestResult {
  ok: boolean
  provider: AiProviderId
  model: string | null
  latencyMs: number
  error?: string
}

/** Lightweight connectivity and auth check: lists/reads model metadata instead of generating tokens. */
export async function testProviderConnection(
  cfg: { provider: AiProviderId; model?: string | null; baseUrl?: string | null; apiKey?: string | null },
  opts: AiCallOptions = {},
): Promise<AiTestResult> {
  const started = Date.now()
  const done = (ok: boolean, model: string | null, error?: string): AiTestResult => ({
    ok,
    provider: cfg.provider,
    model,
    latencyMs: Date.now() - started,
    ...(error ? { error } : {}),
  })
  if (!isDirectProvider(cfg.provider)) {
    return done(false, null, cfg.provider === 'webhook' ? 'Webhook mode is tested by the webhook runner itself' : 'No AI provider is selected')
  }
  let t: Target
  try {
    t = target({ ...cfg, provider: cfg.provider })
  } catch (err) {
    return done(false, cfg.model ?? null, err instanceof Error ? err.message : 'Invalid settings')
  }
  const testOpts = { ...opts, timeoutMs: opts.timeoutMs ?? 15_000 }
  try {
    if (t.provider === 'gemini') {
      const key = requireKey(t)
      const model = t.model.replace(/^models\//, '')
      await send(`${t.baseUrl}/models/${encodeURIComponent(model)}`, { method: 'GET', headers: { 'x-goog-api-key': key } }, t, testOpts)
    } else if (t.provider === 'anthropic') {
      const key = requireKey(t)
      await send(
        `${t.baseUrl}/models/${encodeURIComponent(t.model)}`,
        { method: 'GET', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } },
        t,
        testOpts,
      )
    } else if (t.provider === 'ollama') {
      const headers: Record<string, string> = {}
      if (t.apiKey) headers.authorization = 'Bearer ' + t.apiKey
      const res = await send(`${t.baseUrl}/models`, { method: 'GET', headers }, t, testOpts)
      try {
        const data = JSON.parse(res.text)
        const ids: string[] = Array.isArray(data?.data) ? data.data.map((m: any) => String(m?.id ?? '')) : []
        if (ids.length && !ids.includes(t.model) && !ids.includes(t.model + ':latest')) {
          return done(false, t.model, `Connected, but model "${t.model}" is not available. Available: ${ids.slice(0, 8).join(', ')}`)
        }
      } catch {
        // A non-JSON model list still proves the server answered.
      }
    } else {
      const key = requireKey(t)
      await send(`${t.baseUrl}/models/${encodeURIComponent(t.model)}`, { method: 'GET', headers: { authorization: 'Bearer ' + key } }, t, testOpts)
    }
    return done(true, t.model)
  } catch (err) {
    return done(false, t.model, err instanceof Error ? scrub(err.message, t.apiKey) : 'Connection failed')
  }
}
