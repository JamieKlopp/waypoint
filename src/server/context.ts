import fs from 'node:fs'
import type { Config } from './config'
import { Db } from './db/sqlite'
import { migrate } from './db/schema'
import { EventBus } from './events'
import { Storage } from './storage'

export interface Ctx {
  db: Db
  config: Config
  bus: EventBus
  storage: Storage
  now: () => Date
  workspaceId: string
}

export interface CreateCtxOptions {
  inMemory?: boolean
  now?: () => Date
}

export function createCtx(config: Config, opts: CreateCtxOptions = {}): Ctx {
  if (!opts.inMemory) fs.mkdirSync(config.dataDir, { recursive: true })
  const db = new Db(opts.inMemory ? ':memory:' : config.dbPath)
  migrate(db)
  const ctx: Ctx = {
    db,
    config,
    bus: new EventBus(),
    storage: new Storage(config.uploadsDir),
    now: opts.now ?? (() => new Date()),
    workspaceId: '',
  }
  ctx.workspaceId = ensureWorkspace(ctx)
  return ctx
}

function ensureWorkspace(ctx: Ctx): string {
  const row = ctx.db.get<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at LIMIT 1')
  if (row) return row.id
  const id = 'ws_main'
  ctx.db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    id,
    ctx.config.workspaceName,
    ctx.now().toISOString(),
  ])
  return id
}

export function nowIso(ctx: Ctx): string {
  return ctx.now().toISOString()
}
