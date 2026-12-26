import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomId } from './util/ids'

const KEY_RE = /^\d{4}\/\d{2}\/[a-z0-9]{16}(\.[a-z0-9]{1,8})?$/

/** Stores uploaded files on the local disk under the data directory. */
export class Storage {
  constructor(public readonly root: string) {
    fs.mkdirSync(root, { recursive: true })
  }

  async save(data: Uint8Array, ext: string, now = new Date()): Promise<string> {
    const safeExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)
    const dir = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`
    const key = `${dir}/${randomId(16)}${safeExt ? '.' + safeExt : ''}`
    await fsp.mkdir(path.join(this.root, dir), { recursive: true })
    await fsp.writeFile(path.join(this.root, key), data, { flag: 'wx' })
    return key
  }

  resolve(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('Invalid storage key')
    return path.join(this.root, key)
  }

  exists(key: string): boolean {
    try {
      return fs.statSync(this.resolve(key)).isFile()
    } catch {
      return false
    }
  }

  async remove(key: string): Promise<void> {
    try {
      await fsp.unlink(this.resolve(key))
    } catch {
      /* already gone */
    }
  }
}
