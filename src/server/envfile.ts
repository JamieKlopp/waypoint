import fs from 'node:fs'
import path from 'node:path'

/** Loads a local .env file without overriding variables that are already set. */
export function loadDotEnv(file = path.resolve(process.cwd(), '.env')): void {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (!/^[A-Z0-9_]+$/.test(key) || process.env[key] !== undefined) continue
    let value = trimmed.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    process.env[key] = value
  }
}

export async function readSecretFromEnvOrStdin(): Promise<string> {
  if (process.env.WOODSTACK_PASSWORD) return process.env.WOODSTACK_PASSWORD
  if (process.env.WAYPOINT_PASSWORD) return process.env.WAYPOINT_PASSWORD
  if (process.stdin.isTTY) {
    throw new Error(
      "Set WOODSTACK_PASSWORD (or WAYPOINT_PASSWORD) or pipe the password on stdin.\nExample: WOODSTACK_PASSWORD='a long secret' npm run hash-password",
    )
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  const password = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
  if (!password) throw new Error('Password is empty')
  return password
}
