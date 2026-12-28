import type { Hono } from 'hono'
import type { Context } from 'hono'
import type { Ctx } from '../context'
import { resolveAuth } from '../auth'
import { badRequest, forbidden } from '../util/errors'
import { readJson, requireActor, type AppEnv } from './helpers'
import { assertSessionAuth, createApiToken, listApiTokens, revokeApiToken } from '../services/apiTokens'
import { handleMcpPayload, parseError, MCP_LATEST_PROTOCOL, MCP_PROTOCOL_VERSIONS } from '../mcp/server'
import {
  OAUTH_SUPPORTED_SCOPES,
  exchangeAuthorizationCode,
  issueAuthorizationCode,
  registerOAuthClient,
  validateAuthorizationRequest,
} from '../services/oauth'
import { MCP_TOOLS } from '../mcp/tools'
import { buildOpenApiSpec } from '../openapi'
import { isWorkspaceAdmin } from '../services/feedback'
import {
  getAiSettingsView,
  getAiStatus,
  isDirectProvider,
  providerMeta,
  resolveAiProvider,
  saveAiSettings,
  testProviderConnection,
  type AiProviderId,
  AI_PROVIDERS,
} from '../services/aiProviders'
import { resolveAiPmWebhookConfig } from '../services/aiPm'

const MCP_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'mcp-protocol-version, www-authenticate',
  'access-control-max-age': '600',
}

function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(MCP_CORS_HEADERS)) res.headers.set(k, v)
  return res
}

/** Public origin of this server, honoring WAYPOINT_PUBLIC_URL and trusted proxy headers. */
export function publicOrigin(ctx: Ctx, c: Context): string {
  const base = ctx.config.basePath === '/' ? '' : ctx.config.basePath.replace(/\/$/, '')
  if (ctx.config.publicUrl) return ctx.config.publicUrl
  const forwardedProto = ctx.config.trustProxy ? c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() : undefined
  const forwardedHost = ctx.config.trustProxy ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim() : undefined
  const reqUrl = new URL(c.req.url)
  const proto = forwardedProto || reqUrl.protocol.replace(':', '')
  const host = forwardedHost || c.req.header('host') || reqUrl.host
  return proto + '://' + host + base
}

export function registerConnectorRoutes(app: Hono<AppEnv>, ctx: Ctx): void {
  // ---- Scoped API tokens (managed only from a normal signed-in session) ----
  const sessionActor = (c: Context<AppEnv>) => {
    const actor = requireActor(c)
    assertSessionAuth(c.get('auth')?.apiToken)
    return actor
  }

  app.get('/api/tokens', (c) => {
    const actor = sessionActor(c)
    return c.json({ tokens: listApiTokens(ctx, actor) }, 200, { 'cache-control': 'no-store' })
  })

  app.post('/api/tokens', async (c) => {
    const actor = sessionActor(c)
    const body = await readJson(c)
    const created = createApiToken(ctx, actor, {
      name: typeof body.name === 'string' ? body.name : undefined,
      scopes: body.scopes,
      expiresInDays: body.expiresInDays,
    })
    return c.json({ token: created.token, info: created.info }, 201, { 'cache-control': 'no-store' })
  })

  app.delete('/api/tokens/:id', (c) => {
    const actor = sessionActor(c)
    return c.json({ token: revokeApiToken(ctx, actor, c.req.param('id')) })
  })


  // ---- BYOAI provider settings (AI Project Builder on the workspace's own AI account) ----
  app.get('/api/ai/settings', (c) => {
    const actor = sessionActor(c)
    if (!isWorkspaceAdmin(actor)) return c.json(getAiStatus(ctx), 200, { 'cache-control': 'no-store' })
    return c.json(getAiSettingsView(ctx), 200, { 'cache-control': 'no-store' })
  })

  app.get('/api/ai/status', (c) => {
    sessionActor(c)
    return c.json(getAiStatus(ctx), 200, { 'cache-control': 'no-store' })
  })

  app.put('/api/ai/settings', async (c) => {
    const actor = sessionActor(c)
    if (!isWorkspaceAdmin(actor)) throw forbidden('Only workspace admins can change AI provider settings')
    const body = await readJson(c, 16_000)
    return c.json(saveAiSettings(ctx, actor.member.id, body), 200, { 'cache-control': 'no-store' })
  })

  app.post('/api/ai/settings/test', async (c) => {
    const actor = sessionActor(c)
    if (!isWorkspaceAdmin(actor)) throw forbidden('Only workspace admins can test AI provider settings')
    const body = await readJson(c, 16_000)
    const saved = resolveAiProvider(ctx)

    let provider: AiProviderId = saved.provider
    if (body.provider !== undefined) {
      const p = String(body.provider).trim().toLowerCase()
      if (!(AI_PROVIDERS as string[]).includes(p)) throw badRequest('Unknown provider')
      provider = p as AiProviderId
    }
    const sameProvider = provider === saved.provider
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : sameProvider ? saved.model : providerMeta(provider).defaultModel
    const baseUrl =
      typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : sameProvider ? saved.baseUrl : providerMeta(provider).defaultBaseUrl
    const suppliedKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : null
    const apiKey = suppliedKey ?? (sameProvider ? saved.apiKey : null)

    if (provider === 'webhook') {
      const ok = !!resolveAiPmWebhookConfig()
      return c.json(
        { ok, provider, model: null, latencyMs: 0, ...(ok ? {} : { error: 'WAYPOINT_AI_WEBHOOK_URL and WAYPOINT_AI_WEBHOOK_SECRET are not both set' }) },
        200,
        { 'cache-control': 'no-store' },
      )
    }
    if (!isDirectProvider(provider)) {
      return c.json({ ok: false, provider, model: null, latencyMs: 0, error: 'No AI provider is selected' }, 200, { 'cache-control': 'no-store' })
    }
    const result = await testProviderConnection({ provider, model, baseUrl, apiKey })
    return c.json(result, 200, { 'cache-control': 'no-store' })
  })

  // ---- OpenAPI 3.1 spec (public; describes the API but contains no data) ----
  app.get('/api/openapi.json', (c) =>
    withCors(c.json(buildOpenApiSpec(publicOrigin(ctx, c), ctx.config.version), 200, { 'cache-control': 'no-cache' })),
  )
  app.options('/api/openapi.json', () => withCors(new Response(null, { status: 204 })))

  // ---- OAuth 2.1 & MCP discovery metadata (RFC 9728 + RFC 8414) ----
  app.get('/.well-known/oauth-protected-resource', (c) => {
    const origin = publicOrigin(ctx, c)
    return withCors(
      c.json(
        {
          resource: origin + '/mcp',
          authorization_servers: [origin],
          bearer_methods_supported: ['header'],
          scopes_supported: OAUTH_SUPPORTED_SCOPES,
        },
        200,
        { 'cache-control': 'no-cache' },
      ),
    )
  })
  app.options('/.well-known/oauth-protected-resource', () => withCors(new Response(null, { status: 204 })))

  app.get('/.well-known/oauth-authorization-server', (c) => {
    const origin = publicOrigin(ctx, c)
    return withCors(
      c.json(
        {
          issuer: origin,
          authorization_endpoint: origin + '/api/oauth/authorize',
          token_endpoint: origin + '/api/oauth/token',
          registration_endpoint: origin + '/api/oauth/register',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: OAUTH_SUPPORTED_SCOPES,
        },
        200,
        { 'cache-control': 'no-cache' },
      ),
    )
  })
  app.options('/.well-known/oauth-authorization-server', () => withCors(new Response(null, { status: 204 })))

  // ---- OAuth 2.1 Authorization Code + PKCE (S256) endpoints ----
  app.post('/api/oauth/register', async (c) => {
    const actor = sessionActor(c)
    if (!isWorkspaceAdmin(actor)) throw forbidden('Only workspace admins can register OAuth 2.1 clients')
    const body = await readJson(c, 16_000)
    const client = registerOAuthClient(ctx, actor, body)
    return c.json(client, 201, { 'cache-control': 'no-store' })
  })

  app.get('/api/oauth/authorize', (c) => {
    const actor = sessionActor(c)
    const clientId = c.req.query('client_id') ?? ''
    const redirectUri = c.req.query('redirect_uri') ?? ''
    const responseType = c.req.query('response_type') ?? 'code'
    if (responseType !== 'code') throw badRequest('response_type must be code')
    const codeChallenge = c.req.query('code_challenge') ?? ''
    const codeChallengeMethod = c.req.query('code_challenge_method') ?? ''
    const scope = c.req.query('scope') ?? undefined
    const state = c.req.query('state') ?? undefined

    const validated = validateAuthorizationRequest(ctx, {
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      scope,
      state,
    })
    if (c.req.query('approve') === '1' || c.req.query('approve') === 'true') {
      const issued = issueAuthorizationCode(ctx, actor.member, {
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        state,
      })
      return c.json(issued, 200, { 'cache-control': 'no-store' })
    }
    return c.json(
      {
        client: {
          client_id: validated.client.client_id,
          name: validated.client.name,
          member_id: validated.client.member_id,
        },
        redirect_uri: validated.redirectUri,
        scopes: validated.scopes,
        state: validated.state,
        code_challenge_method: 'S256',
      },
      200,
      { 'cache-control': 'no-store' },
    )
  })

  app.post('/api/oauth/authorize', async (c) => {
    const actor = sessionActor(c)
    const body = await readJson(c, 16_000)
    const responseType = typeof body.response_type === 'string' ? body.response_type : 'code'
    if (responseType !== 'code') throw badRequest('response_type must be code')
    const issued = issueAuthorizationCode(ctx, actor.member, {
      clientId: typeof body.client_id === 'string' ? body.client_id : '',
      redirectUri: typeof body.redirect_uri === 'string' ? body.redirect_uri : '',
      codeChallenge: typeof body.code_challenge === 'string' ? body.code_challenge : '',
      codeChallengeMethod: typeof body.code_challenge_method === 'string' ? body.code_challenge_method : '',
      scope: typeof body.scope === 'string' ? body.scope : undefined,
      state: typeof body.state === 'string' ? body.state : undefined,
    })
    return c.json(issued, 200, { 'cache-control': 'no-store' })
  })

  app.options('/api/oauth/token', () => withCors(new Response(null, { status: 204 })))
  app.post('/api/oauth/token', async (c) => {
    const ct = (c.req.header('content-type') ?? '').toLowerCase()
    let params: Record<string, string> = {}
    if (ct.includes('application/x-www-form-urlencoded')) {
      const text = await c.req.text()
      const sp = new URLSearchParams(text)
      for (const [k, v] of sp.entries()) params[k] = v
    } else {
      const body = await readJson(c, 16_000)
      for (const [k, v] of Object.entries(body)) {
        if (typeof v === 'string') params[k] = v
      }
    }
    const tokenRes = exchangeAuthorizationCode(ctx, {
      grantType: params.grant_type ?? '',
      code: params.code ?? '',
      redirectUri: params.redirect_uri ?? '',
      clientId: params.client_id ?? '',
      codeVerifier: params.code_verifier ?? '',
    })
    return withCors(c.json(tokenRes, 200, { 'cache-control': 'no-store', pragma: 'no-cache' }))
  })

  // ---- MCP discovery metadata ----
  app.get('/.well-known/mcp.json', (c) => {
    const origin = publicOrigin(ctx, c)
    return withCors(
      c.json(
        {
          name: 'waypoint',
          title: 'Woodstack',
          description: 'Self-hosted Human + Agent OS: Kanban boards, Timeline/Gantt CPM, Workload, and AI Agent connectors.',
          version: ctx.config.version,
          protocolVersions: MCP_PROTOCOL_VERSIONS,
          transport: { type: 'streamable-http', endpoint: origin + '/mcp' },
          endpoint: origin + '/mcp',
          authentication: {
            type: 'bearer',
            header: 'Authorization',
            scheme: 'Bearer',
            tokenPrefix: 'wp_',
            oauthProtectedResource: origin + '/.well-known/oauth-protected-resource',
            oauthAuthorizationServer: origin + '/.well-known/oauth-authorization-server',
            scopes: ['read', 'write'],
            description: 'Authenticate with an OAuth 2.1 access token (wo_...) or a scoped API/Agent token (wp_...).',
          },
          openapi: origin + '/api/openapi.json',
          capabilities: { tools: true, resources: true, prompts: false },
          tools: MCP_TOOLS.map((t) => ({ name: t.name, scope: t.scope, description: t.description })),
          stdio: { command: 'npx', args: ['-y', 'waypoint-mcp'], env: ['WAYPOINT_URL', 'WAYPOINT_API_TOKEN'] },
        },
        200,
        { 'cache-control': 'no-cache' },
      ),
    )
  })
  app.options('/.well-known/mcp.json', () => withCors(new Response(null, { status: 204 })))

  // ---- MCP Streamable HTTP endpoint ----
  app.options('/mcp', () => withCors(new Response(null, { status: 204 })))

  app.post('/mcp', async (c) => {
    const origin = publicOrigin(ctx, c)
    const auth = resolveAuth(ctx, c)
    if (!auth.gate || !auth.member) {
      return withCors(
        c.json({ error: 'unauthenticated', message: 'Send a Woodstack API token (wp_...) or OAuth 2.1 access token (wo_...) as "Authorization: Bearer ...".' }, 401, {
          'www-authenticate': `Bearer realm="woodstack", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        }),
      )
    }
    const text = await c.req.text()
    if (text.length > 1_000_000) return withCors(c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, 413))
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      return withCors(c.json(parseError(), 400))
    }
    const requestedProto = c.req.header('mcp-protocol-version')?.trim()
    const negotiatedProto = requestedProto && MCP_PROTOCOL_VERSIONS.includes(requestedProto) ? requestedProto : MCP_LATEST_PROTOCOL
    const caller = {
      actor: { member: auth.member, clientId: 'mcp' },
      scopes: auth.apiToken ? auth.apiToken.scopes : null,
    }
    const { status, body } = await handleMcpPayload(ctx, caller, payload)
    if (body === null) return withCors(c.body(null, status))
    return withCors(c.json(body, status, { 'mcp-protocol-version': negotiatedProto }))
  })

  // Stateless server: no SSE stream to open and no session to delete.
  app.get('/mcp', (c) => withCors(c.json({ error: 'method_not_allowed', message: 'Send MCP JSON-RPC messages with POST /mcp.' }, 405, { allow: 'POST, OPTIONS' })))
  app.delete('/mcp', (c) => withCors(c.json({ error: 'method_not_allowed', message: 'This MCP server is stateless.' }, 405, { allow: 'POST, OPTIONS' })))
}
