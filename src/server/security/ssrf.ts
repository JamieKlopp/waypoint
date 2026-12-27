import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { badRequest } from '../util/errors'

export type LookupFn = (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family: number }>>

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a >= 224) return true // multicast & reserved
  return false
}

/** Expand IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1 to dotted IPv4 when possible. */
function extractMappedIpv4(ipv6: string): string | null {
  const lower = ipv6.toLowerCase()
  const idx = lower.lastIndexOf('::ffff:')
  if (idx === -1) return null
  const tail = lower.slice(idx + 7)
  if (isIP(tail) === 4) return tail
  const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16)
    const lo = parseInt(hexMatch[2], 16)
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  return null
}

/** Returns true if the given IPv4 or IPv6 address is loopback, private, link-local, metadata, or non-routable. */
export function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]
  const family = isIP(ip)
  if (family === 4) return isPrivateIpv4(ip)
  if (family === 6) {
    if (ip === '::' || ip === '::1') return true
    if (ip.startsWith('::ffff:')) {
      const mapped = extractMappedIpv4(ip)
      return mapped ? isPrivateIpv4(mapped) : true
    }
    const firstHextet = ip.split(':')[0] ?? ''
    if (firstHextet) {
      const val = parseInt(firstHextet, 16)
      if (!Number.isNaN(val)) {
        // fc00::/7 Unique Local Address (fc00..fdff)
        if ((val & 0xfe00) === 0xfc00) return true
        // fe80::/10 Link-Local (fe80..febf)
        if ((val & 0xffc0) === 0xfe80) return true
        // ff00::/8 Multicast
        if ((val & 0xff00) === 0xff00) return true
        // fec0::/10 Site-local deprecated
        if ((val & 0xffc0) === 0xfec0) return true
      }
    }
    return false
  }
  return true
}

export function isBlockedHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!h) return true
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal' ||
    h === 'instance-data'
  ) {
    return true
  }
  if (isIP(h)) return isPrivateIp(h)
  return false
}

export interface ValidateUrlOptions {
  /** Allow plain http:// (defaults to false — production webhooks require https://). */
  allowHttp?: boolean
  /** Custom DNS lookup implementation for tests. */
  lookup?: LookupFn
}

/** Synchronous URL + literal IP SSRF check for validating webhook URLs on save. */
export function validateWebhookUrlSync(rawUrl: string, opts: ValidateUrlOptions = {}): URL {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) throw badRequest('Webhook URL is required')
  if (trimmed.length > 2000) throw badRequest('Webhook URL is too long')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw badRequest('Webhook URL must be a valid URL')
  }
  const allowedProtocols = opts.allowHttp ? ['https:', 'http:'] : ['https:']
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw badRequest(opts.allowHttp ? 'Webhook URL must use https:// or http://' : 'Webhook URL must use https://')
  }
  if (parsed.username || parsed.password) {
    throw badRequest('Webhook URL must not contain embedded credentials')
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw badRequest('Webhook URL cannot target localhost, private networks, or link-local addresses')
  }
  return parsed
}

/** Full SSRF check: validates URL syntax/scheme AND resolves DNS to reject private/loopback/metadata IPs. */
export async function assertSafePublicUrl(rawUrl: string, opts: ValidateUrlOptions = {}): Promise<URL> {
  const parsed = validateWebhookUrlSync(rawUrl, opts)
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw badRequest('Webhook URL cannot target localhost, private networks, or link-local addresses')
    }
    return parsed
  }
  const resolver: LookupFn = opts.lookup ?? ((h, o) => dnsLookup(h, o))
  let records: Array<{ address: string; family: number }>
  try {
    records = await resolver(host, { all: true })
  } catch {
    throw badRequest('Webhook hostname could not be resolved')
  }
  if (!records.length) {
    throw badRequest('Webhook hostname did not resolve to any address')
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw badRequest('Webhook URL resolved to a blocked private or loopback IP address')
    }
  }
  return parsed
}
