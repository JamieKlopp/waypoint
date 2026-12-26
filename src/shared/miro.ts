export interface MiroLink {
  boardId: string
  /** The canonical board URL users open in a new tab. */
  boardUrl: string
  /** Miro's documented live-embed URL for an iframe. */
  embedUrl: string
}

const HOSTS = new Set(['miro.com', 'www.miro.com'])

/**
 * Accepts links such as https://miro.com/app/board/uXjVExample0=/?moveToWidget=123
 * and https://miro.com/app/live-embed/uXjVExample0=/ and returns the board id plus
 * the live-embed URL (https://miro.com/app/live-embed/{board_id}/?autoplay=true).
 */
export function parseMiroUrl(raw: string | null | undefined): MiroLink | null {
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname.toLowerCase())) return null
  const m = url.pathname.match(/^\/app\/(?:board|live-embed)\/([A-Za-z0-9_\-=]+)\/?/)
  if (!m) return null
  const boardId = m[1]
  const params = new URLSearchParams({ autoplay: 'true' })
  const widget = url.searchParams.get('moveToWidget')
  if (widget && /^\d+$/.test(widget)) params.set('moveToWidget', widget)
  return {
    boardId,
    boardUrl: `https://miro.com/app/board/${boardId}/${widget && /^\d+$/.test(widget) ? `?moveToWidget=${widget}` : ''}`,
    embedUrl: `https://miro.com/app/live-embed/${boardId}/?${params.toString()}`,
  }
}

export function isMiroUrl(raw: string | null | undefined): boolean {
  return parseMiroUrl(raw) !== null
}
