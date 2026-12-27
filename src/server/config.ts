import path from 'node:path'
import type { AuthMode } from '../shared/types'

export interface Config {
  host: string
  port: number
  dataDir: string
  dbPath: string
  uploadsDir: string
  publicDir: string
  basePath: string
  authMode: AuthMode
  passwordHash: string | null
  password: string | null
  sessionDays: number
  /** Extra browser origins allowed to call the API cross-origin (the native app origins are always allowed). */
  corsOrigins: string[]
  cookieSecure: 'auto' | boolean
  trustProxy: boolean
  maxUploadMb: number
  seed: 'sample' | 'none'
  workspaceName: string
  allowSelfSignup: boolean
  dueSoonHours: number
  dueJobMinutes: number
  headerAuth: {
    userHeader: string
    nameHeader: string | null
    emailHeader: string | null
    trustedProxies: string[]
    autoProvision: boolean
    admins: string[]
  }
  loginRateLimit: { attempts: number; windowMinutes: number }
  version: string
  /** Public base URL of this server (WAYPOINT_PUBLIC_URL), used in OpenAPI and connector discovery. */
  publicUrl: string | null
  jira: {
    baseUrl: string | null
    email: string | null
    apiToken: string | null
    webhookSecret: string | null
    /** "basic" (Cloud email + token), "bearer" (Data Center PAT or an OAuth access token), or "oauth" (bearer until 3LO is wired). */
    auth: 'basic' | 'bearer' | 'oauth'
    apiVersion: '2' | '3'
  }
}

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())
}

function num(v: string | undefined, fallback: number): number {
  if (v === undefined || v === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function jiraConfig(env: NodeJS.ProcessEnv): Config['jira'] {
  const base = (env.JIRA_BASE_URL ?? '').trim().replace(/\/+$/, '')
  const authRaw = (env.JIRA_AUTH ?? '').trim().toLowerCase()
  const email = env.JIRA_EMAIL?.trim() || null
  const apiToken = env.JIRA_API_TOKEN?.trim() || null
  const auth = authRaw === 'bearer' || authRaw === 'oauth' ? authRaw : email ? 'basic' : 'bearer'
  const version = env.JIRA_API_VERSION === '2' ? '2' : '3'
  return {
    baseUrl: base || null,
    email,
    apiToken,
    webhookSecret: env.JIRA_WEBHOOK_SECRET?.trim() || null,
    auth,
    apiVersion: version,
  }
}

export function jiraConfigured(cfg: Config): boolean {
  return !!(cfg.jira.baseUrl && cfg.jira.apiToken && (cfg.jira.auth !== 'basic' || cfg.jira.email))
}

function list(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function normalizeBasePath(raw: string | undefined): string {
  let p = (raw ?? '/').trim()
  if (!p.startsWith('/')) p = '/' + p
  if (!p.endsWith('/')) p = p + '/'
  return p.replace(/\/{2,}/g, '/')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const dataDir = path.resolve(env.WAYPOINT_DATA_DIR ?? './data')
  const cookieSecureRaw = (env.WAYPOINT_COOKIE_SECURE ?? 'auto').toLowerCase()
  const authMode = (env.WAYPOINT_AUTH_MODE ?? 'password').toLowerCase() === 'header' ? 'header' : 'password'
  const cfg: Config = {
    host: env.WAYPOINT_HOST ?? '0.0.0.0',
    port: num(env.WAYPOINT_PORT ?? env.PORT, 3000),
    dataDir,
    // WAYPOINT_DB_PATH lets an existing install keep its database file name. Relative paths resolve inside the data directory.
    dbPath: env.WAYPOINT_DB_PATH?.trim() ? path.resolve(dataDir, env.WAYPOINT_DB_PATH.trim()) : path.join(dataDir, 'waypoint.db'),
    uploadsDir: path.join(dataDir, 'uploads'),
    publicDir: path.resolve(env.WAYPOINT_PUBLIC_DIR ?? path.join(process.cwd(), 'dist', 'public')),
    basePath: normalizeBasePath(env.WAYPOINT_BASE_PATH),
    authMode,
    passwordHash: env.WAYPOINT_PASSWORD_HASH?.trim() || null,
    password: env.WAYPOINT_PASSWORD || null,
    sessionDays: num(env.WAYPOINT_SESSION_DAYS, 30),
    corsOrigins: list(env.WAYPOINT_CORS_ORIGINS).map((o) => o.replace(/\/+$/, '')),
    cookieSecure: cookieSecureRaw === 'auto' ? 'auto' : bool(cookieSecureRaw, false),
    trustProxy: bool(env.WAYPOINT_TRUST_PROXY, false),
    maxUploadMb: num(env.WAYPOINT_MAX_UPLOAD_MB, 50),
    seed: (env.WAYPOINT_SEED ?? 'sample').toLowerCase() === 'none' ? 'none' : 'sample',
    workspaceName: env.WAYPOINT_WORKSPACE_NAME ?? 'Waypoint Workspace',
    allowSelfSignup: bool(env.WAYPOINT_ALLOW_SELF_SIGNUP, true),
    dueSoonHours: num(env.WAYPOINT_DUE_SOON_HOURS, 24),
    dueJobMinutes: num(env.WAYPOINT_DUE_JOB_MINUTES, 5),
    headerAuth: {
      userHeader: (env.WAYPOINT_AUTH_HEADER ?? 'x-forwarded-user').toLowerCase(),
      nameHeader: env.WAYPOINT_AUTH_NAME_HEADER?.toLowerCase() || null,
      emailHeader: env.WAYPOINT_AUTH_EMAIL_HEADER?.toLowerCase() || null,
      trustedProxies: list(env.WAYPOINT_TRUSTED_PROXIES ?? '127.0.0.1,::1'),
      autoProvision: bool(env.WAYPOINT_AUTO_PROVISION, true),
      admins: list(env.WAYPOINT_ADMINS).map((s) => s.toLowerCase()),
    },
    loginRateLimit: {
      attempts: num(env.WAYPOINT_LOGIN_ATTEMPTS, 10),
      windowMinutes: num(env.WAYPOINT_LOGIN_WINDOW_MINUTES, 15),
    },
    version: env.WAYPOINT_VERSION ?? '0.1.0',
    publicUrl: env.WAYPOINT_PUBLIC_URL?.trim().replace(/\/+$/, '') || null,
    jira: jiraConfig(env),
    ...overrides,
  }
  return cfg
}

export function assertConfigUsable(cfg: Config): void {
  if (cfg.authMode === 'password' && !cfg.passwordHash && !cfg.password) {
    throw new Error(
      [
        'No site password is configured, so Waypoint will not start.',
        'Set WAYPOINT_PASSWORD_HASH (recommended) or WAYPOINT_PASSWORD in the environment or in a .env file.',
        'Generate a hash with:  npm run hash-password   (or: node dist/server.mjs hash-password)',
      ].join('\n'),
    )
  }
}
