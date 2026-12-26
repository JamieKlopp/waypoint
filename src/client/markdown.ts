import MarkdownIt from 'markdown-it'
import { asset } from './api'

const md = new MarkdownIt({ html: false, linkify: false, breaks: true })

md.validateLink = (url: string) => safeHref(url)

md.renderer.rules.text = (tokens, idx, _options, env) => {
  const escaped = md.utils.escapeHtml(tokens[idx].content)
  const names = (env as { usernames?: Set<string> } | undefined)?.usernames ?? new Set<string>()
  return escaped.replace(/(^|[^\w@.])@([a-z0-9][a-z0-9._-]{0,38}[a-z0-9]|[a-z0-9])/gi, (full, prefix, name) => {
    if (!names.has(String(name).toLowerCase())) return full
    return `${prefix}<span class="mention">@${md.utils.escapeHtml(String(name))}</span>`
  })
}

function attr(token: { attrGet: (name: string) => string | number | null }, name: string): string {
  const value = token.attrGet(name)
  return value == null ? '' : String(value)
}

const linkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = attr(tokens[idx], 'href')
  if (!safeHref(href)) tokens[idx].attrSet('href', '#')
  else if (/^https?:/i.test(href)) {
    tokens[idx].attrSet('target', '_blank')
    tokens[idx].attrSet('rel', 'noreferrer noopener')
  } else tokens[idx].attrSet('href', asset(href))
  return linkOpen(tokens, idx, options, env, self)
}

md.renderer.rules.image = (tokens, idx) => {
  const src = attr(tokens[idx], 'src')
  const alt = md.utils.escapeHtml(tokens[idx].content || 'Image')
  if (!safeHref(src)) return `<span class="muted">${alt}</span>`
  const resolved = /^https?:/i.test(src) ? src : asset(src)
  return `<img src="${md.utils.escapeHtml(resolved)}" alt="${alt}" loading="lazy" />`
}

function safeHref(url: string): boolean {
  if (url.startsWith('files/')) return true
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export function renderMarkdown(source: string, usernames: Iterable<string>): string {
  const names = new Set([...usernames].map((name) => name.toLowerCase()))
  return md.render(source || '', { usernames: names })
}
