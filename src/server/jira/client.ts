import type { Config } from '../config'
import { jiraConfigured } from '../config'
import { HttpError } from '../util/errors'

/**
 * Server-side Jira client.
 * Auth is a header strategy so Cloud API tokens (basic), Data Center PATs (bearer),
 * and a future OAuth 2.0 (3LO) access token can share the same calls.
 * The browser never sees the token, and these functions do not log it.
 */
export interface JiraAuth {
  header(): string
}

export interface JiraIssue {
  id: string
  key: string
  summary: string
  status: string
  statusCategory: string
  assignee: string | null
  dueAt: string | null
  priority: string | null
  url: string
}

export interface JiraTransition {
  id: string
  name: string
  to: string
}

export interface JiraClient {
  test(): Promise<{ displayName: string }>
  getIssue(key: string): Promise<JiraIssue>
  search(jql: string, max: number): Promise<JiraIssue[]>
  createIssue(input: { projectKey: string; issueType: string; summary: string; description: string; dueDate: string | null }): Promise<JiraIssue>
  transitions(key: string): Promise<JiraTransition[]>
  transition(key: string, transitionId: string): Promise<void>
  projects(): Promise<Array<{ key: string; name: string }>>
  issueTypes(projectKey: string): Promise<Array<{ id: string; name: string }>>
}

export function jiraAuth(cfg: Config): JiraAuth | null {
  if (!jiraConfigured(cfg)) return null
  const token = cfg.jira.apiToken!
  if (cfg.jira.auth === 'basic') {
    const value = Buffer.from(`${cfg.jira.email}:${token}`).toString('base64')
    return { header: () => `Basic ${value}` }
  }
  // bearer: a Data Center personal access token, or an OAuth 2.0 (3LO) access token
  // supplied in JIRA_API_TOKEN. The 3LO browser dance is not built in; drop a token
  // implementation in here later without changing the call sites.
  return { header: () => `Bearer ${token}` }
}

export function createJiraClient(cfg: Config): JiraClient | null {
  const auth = jiraAuth(cfg)
  if (!auth || !cfg.jira.baseUrl) return null
  return new HttpJiraClient(cfg.jira.baseUrl, cfg.jira.apiVersion, auth)
}

const FIELDS = 'summary,status,assignee,duedate,priority'

function safeMessage(status: number, body: string): string {
  const clipped = body.replace(/[A-Za-z0-9+/=_-]{24,}/g, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 180)
  return clipped ? `Jira returned ${status}: ${clipped}` : `Jira returned ${status}`
}

class HttpJiraClient implements JiraClient {
  constructor(
    private base: string,
    private version: '2' | '3',
    private auth: JiraAuth,
  ) {}

  private async request(method: string, path: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
    const headers: Record<string, string> = {
      authorization: this.auth.header(),
      accept: 'application/json',
      'user-agent': 'Waypoint',
    }
    let payload: string | undefined
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    let response: Response
    try {
      response = await fetch(`${this.base}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(20_000) })
    } catch {
      throw new Error('Jira could not be reached')
    }
    const text = await response.text()
    let json: any = null
    if (text) {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }
    return { status: response.status, json, text }
  }

  private async ok(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.request(method, path, body)
    if (res.status < 200 || res.status >= 300) throw new HttpError(502, 'jira', safeMessage(res.status, res.text))
    return res.json
  }

  async test(): Promise<{ displayName: string }> {
    const me = await this.ok('GET', `/rest/api/${this.version}/myself`)
    const displayName = typeof me?.displayName === 'string' ? me.displayName : 'Jira'
    return { displayName }
  }

  async getIssue(key: string): Promise<JiraIssue> {
    const issue = await this.ok('GET', `/rest/api/${this.version}/issue/${encodeURIComponent(key)}?fields=${FIELDS}`)
    return this.mapIssue(issue)
  }

  async search(jql: string, max: number): Promise<JiraIssue[]> {
    const fields = FIELDS.split(',')
    if (this.version === '3') {
      const modern = await this.request('POST', '/rest/api/3/search/jql', { jql, maxResults: max, fields })
      if (modern.status >= 200 && modern.status < 300) {
        const issues = Array.isArray(modern.json?.issues) ? modern.json.issues : []
        return issues.map((issue: any) => this.mapIssue(issue))
      }
      if (modern.status !== 404) throw new Error(safeMessage(modern.status, modern.text))
    }
    const legacy = await this.ok('GET', `/rest/api/${this.version}/search?jql=${encodeURIComponent(jql)}&maxResults=${max}&fields=${FIELDS}`)
    const issues = Array.isArray(legacy?.issues) ? legacy.issues : []
    return issues.map((issue: any) => this.mapIssue(issue))
  }

  async createIssue(input: { projectKey: string; issueType: string; summary: string; description: string; dueDate: string | null }): Promise<JiraIssue> {
    const description =
      this.version === '3'
        ? {
            type: 'doc',
            version: 1,
            content: input.description
              ? [{ type: 'paragraph', content: [{ type: 'text', text: input.description.slice(0, 10_000) }] }]
              : [],
          }
        : input.description.slice(0, 10_000)
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey },
      issuetype: { name: input.issueType },
      summary: input.summary.slice(0, 255),
      description,
    }
    if (input.dueDate) fields.duedate = input.dueDate
    const created = await this.ok('POST', `/rest/api/${this.version}/issue`, { fields })
    const key = String(created?.key || '')
    if (!key) throw new Error('Jira did not return an issue key')
    return this.getIssue(key)
  }

  async transitions(key: string): Promise<JiraTransition[]> {
    const data = await this.ok('GET', `/rest/api/${this.version}/issue/${encodeURIComponent(key)}/transitions`)
    const rows = Array.isArray(data?.transitions) ? data.transitions : []
    return rows.map((row: any) => ({
      id: String(row.id),
      name: String(row.name || ''),
      to: String(row.to?.name || row.name || ''),
    }))
  }

  async transition(key: string, transitionId: string): Promise<void> {
    await this.ok('POST', `/rest/api/${this.version}/issue/${encodeURIComponent(key)}/transitions`, {
      transition: { id: transitionId },
    })
  }

  async projects(): Promise<Array<{ key: string; name: string }>> {
    const searched = await this.request('GET', `/rest/api/${this.version}/project/search?maxResults=50`)
    const values = searched.status < 300 && Array.isArray(searched.json?.values) ? searched.json.values : null
    const rows = values ?? (await this.ok('GET', `/rest/api/${this.version}/project`))
    const list = Array.isArray(rows) ? rows : []
    return list
      .filter((row: any) => row && typeof row.key === 'string')
      .map((row: any) => ({ key: row.key as string, name: String(row.name || row.key) }))
  }

  async issueTypes(projectKey: string): Promise<Array<{ id: string; name: string }>> {
    const project = await this.ok('GET', `/rest/api/${this.version}/project/${encodeURIComponent(projectKey)}`)
    const types = Array.isArray(project?.issueTypes) ? project.issueTypes : []
    return types
      .filter((row: any) => row && !row.subtask)
      .map((row: any) => ({ id: String(row.id), name: String(row.name || 'Task') }))
  }

  private mapIssue(issue: any): JiraIssue {
    const fields = issue?.fields ?? {}
    const due = typeof fields.duedate === 'string' ? fields.duedate : null
    return {
      id: String(issue?.id || ''),
      key: String(issue?.key || ''),
      summary: String(fields.summary || ''),
      status: String(fields.status?.name || ''),
      statusCategory: String(fields.status?.statusCategory?.name || ''),
      assignee: typeof fields.assignee?.displayName === 'string' ? fields.assignee.displayName : null,
      dueAt: due,
      priority: typeof fields.priority?.name === 'string' ? fields.priority.name : null,
      url: `${this.base}/browse/${encodeURIComponent(String(issue?.key || ''))}`,
    }
  }
}

export function plainDescription(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[#>*_`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 10_000)
}

const ISSUE_KEY = /^[A-Z][A-Z0-9]+-\d+$/i

export function issueKeyFrom(raw: string): string | null {
  const text = raw.trim()
  const browse = text.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/i)
  if (browse) return browse[1].toUpperCase()
  const selected = text.match(/selectedIssue=([A-Z][A-Z0-9]+-\d+)/i)
  if (selected) return selected[1].toUpperCase()
  if (ISSUE_KEY.test(text)) return text.toUpperCase()
  return null
}
