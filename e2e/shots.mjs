import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { chromium } from 'playwright'

const port = 3098
const password = 'e2e-site-password'
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waypoint-shots-'))
const outDir = '/opt/cursor/artifacts'
fs.mkdirSync(outDir, { recursive: true })

const issues = new Map([
  ['CAB-1', { summary: 'Desk lamp', status: 'To Do' }],
  ['CAB-2', { summary: 'Door study', status: 'WIP' }],
])
function issue(key) {
  const row = issues.get(key) || { summary: key, status: 'To Do' }
  return {
    id: key,
    key,
    fields: {
      summary: row.summary,
      status: { name: row.status, statusCategory: { name: 'In Progress' } },
      assignee: { displayName: 'Riley Okonkwo' },
      duedate: '2026-12-20',
      priority: { name: 'Medium' },
    },
  }
}
const mock = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const send = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  if (req.method === 'GET' && url.pathname.endsWith('/myself')) return send(200, { displayName: 'Mock Jira' })
  if (req.method === 'GET' && url.pathname.endsWith('/project/search')) return send(200, { values: [{ key: 'CAB', name: 'Launch' }] })
  if (req.method === 'GET' && /\/project\/CAB$/.test(url.pathname)) return send(200, { issueTypes: [{ id: '1', name: 'Task', subtask: false }] })
  if (req.method === 'GET' && /\/issue\/(CAB-\d+)\/transitions$/.test(url.pathname)) {
    return send(200, { transitions: [{ id: '31', name: 'Start', to: { name: 'WIP' } }] })
  }
  const found = url.pathname.match(/\/issue\/(CAB-\d+)$/)
  if (req.method === 'GET' && found) return send(200, issue(found[1]))
  if (req.method === 'POST' && url.pathname.endsWith('/search/jql')) return send(200, { issues: [issue('CAB-1'), issue('CAB-2')] })
  if (req.method === 'POST' && url.pathname.endsWith('/issue')) {
    issues.set('CAB-9', { summary: 'Build the onboarding flow', status: 'WIP' })
    return send(201, { key: 'CAB-9', id: 'CAB-9' })
  }
  if (req.method === 'POST' && /\/transitions$/.test(url.pathname)) return send(204)
  send(404, { error: 'missing' })
})
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
const mockUrl = `http://127.0.0.1:${mock.address().port}`

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.mjs'], {
  env: {
    ...process.env,
    WAYPOINT_PASSWORD: password,
    WAYPOINT_DATA_DIR: dataDir,
    WAYPOINT_PORT: String(port),
    WAYPOINT_HOST: '127.0.0.1',
    WAYPOINT_SEED: 'sample',
    WAYPOINT_DUE_JOB_MINUTES: '0',
    JIRA_BASE_URL: mockUrl,
    JIRA_EMAIL: 'avery@example.com',
    JIRA_API_TOKEN: 'mock-token-not-a-secret',
    JIRA_WEBHOOK_SECRET: 'hook-secret',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
server.stdout.on('data', (chunk) => { serverLog += chunk.toString() })
server.stderr.on('data', (chunk) => { serverLog += chunk.toString() })
const base = `http://127.0.0.1:${port}`

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${base}/healthz`)
      if (res.ok) return
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`server did not start\n${serverLog}`)
}

const browser = await chromium.launch({
  executablePath: process.env.WAYPOINT_CHROME || '/usr/local/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  await waitForServer()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const desktop = await context.newPage()
  desktop.on('pageerror', (err) => { throw err })
  await desktop.goto(base)
  await desktop.getByLabel('Password').fill(password)
  await desktop.getByRole('button', { name: 'Sign in' }).click()
  await desktop.getByRole('button', { name: /Avery Chen/ }).click()
  await desktop.getByRole('heading', { name: 'Waypoint Workspace' }).waitFor()
  await desktop.locator('a.board-tile', { hasText: 'Product Launch Demo' }).click()
  await desktop.getByRole('heading', { name: 'Product Launch Demo' }).waitFor()
  await desktop.locator('article.card', { hasText: 'Build the onboarding flow' }).waitFor()
  const earlyCookie = (await context.cookies()).map((item) => `${item.name}=${item.value}`).join('; ')
  const earlyBoards = await fetch(`${base}/api/boards`, { headers: { cookie: earlyCookie } }).then((res) => res.json())
  const colorBoardId = earlyBoards.boards.find((board) => board.title === 'Product Launch Demo').id
  const colored = await fetch(`${base}/api/boards/${colorBoardId}`, {
    method: 'PATCH',
    headers: { cookie: earlyCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ backgroundColor: '#fcbd56' }),
  })
  if (!colored.ok) throw new Error(await colored.text())
  await desktop.reload()
  await desktop.locator('article.card', { hasText: 'Build the onboarding flow' }).waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'board-color-desktop.png') })

  await desktop.getByRole('button', { name: 'Calendar' }).click()
  await desktop.getByRole('heading', { name: /2026/ }).waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'calendar-desktop.png') })
  const chip = desktop.locator('.cal-chip', { hasText: 'Build the onboarding flow' }).first()
  const day = desktop.locator('.cal-day').nth(20)
  await chip.dragTo(day)
  await desktop.waitForTimeout(400)

  await desktop.getByRole('button', { name: 'Timeline' }).click()
  await desktop.locator('.tl-name', { hasText: 'Build the onboarding flow' }).waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'timeline-desktop.png') })

  await desktop.locator('.tl-name', { hasText: 'Build the onboarding flow' }).click()
  await desktop.getByRole('dialog').waitFor()
  await desktop.getByRole('checkbox', { name: 'Welcome tour' }).waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'card-checklist-desktop.png') })
  await desktop.getByRole('heading', { name: 'Linked cards' }).scrollIntoViewIfNeeded()
  await desktop.screenshot({ path: path.join(outDir, 'card-links-desktop.png') })

  const cookie = (await context.cookies()).map((item) => `${item.name}=${item.value}`).join('; ')
  const boards = await fetch(`${base}/api/boards`, { headers: { cookie } }).then((res) => res.json())
  const boardId = boards.boards.find((board) => board.title === 'Product Launch Demo').id
  const snap = await fetch(`${base}/api/boards/${boardId}`, { headers: { cookie } }).then((res) => res.json())
  const latch = snap.cards.find((card) => card.title === 'Build the onboarding flow')
  await fetch(`${base}/api/cards/${latch.id}/jira`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'CAB-1' }),
  })
  await desktop.reload()
  await desktop.getByRole('dialog').waitFor()
  await desktop.getByText('CAB-1').waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'card-jira-desktop.png') })
  await desktop.getByRole('button', { name: 'Close card' }).click()
  await desktop.locator('.view-switch').getByRole('button', { name: 'Board' }).click()

  const png = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: { r: 18, g: 52, b: 64 } },
  })
    .composite([
      { input: await sharp({ create: { width: 420, height: 900, channels: 3, background: { r: 252, g: 189, b: 86 } } }).png().toBuffer(), left: 0, top: 0 },
      { input: await sharp({ create: { width: 420, height: 900, channels: 3, background: { r: 232, g: 120, b: 40 } } }).png().toBuffer(), left: 1180, top: 0 },
    ])
    .jpeg()
    .toBuffer()
  const body = new FormData()
  body.append('file', new File([png], 'shop.jpg', { type: 'image/jpeg' }))
  body.append('fit', 'cover')
  const uploaded = await fetch(`${base}/api/boards/${boardId}/background`, { method: 'POST', headers: { cookie }, body })
  if (!uploaded.ok) throw new Error(await uploaded.text())
  await desktop.goto(`${base}/b/${encodeURIComponent(boardId)}`)
  await desktop.getByRole('heading', { name: 'Product Launch Demo' }).waitFor()
  await desktop.locator('article.card', { hasText: 'Build the onboarding flow' }).waitFor()
  await desktop.screenshot({ path: path.join(outDir, 'board-image-desktop.png') })

  const phone = await context.newPage()
  await phone.setViewportSize({ width: 390, height: 844 })
  phone.on('pageerror', (err) => { throw err })
  await phone.goto(`${base}/b/${encodeURIComponent(boardId)}`)
  await phone.getByRole('heading', { name: 'Product Launch Demo' }).waitFor()
  await phone.screenshot({ path: path.join(outDir, 'board-image-phone.png') })
  await phone.getByRole('button', { name: 'Calendar' }).click()
  await phone.getByRole('heading', { name: /2026/ }).waitFor()
  await phone.screenshot({ path: path.join(outDir, 'calendar-phone.png') })
  await phone.getByRole('button', { name: 'Timeline' }).click()
  await phone.locator('.tl-name', { hasText: 'Build the onboarding flow' }).waitFor()
  await phone.screenshot({ path: path.join(outDir, 'timeline-phone.png') })
  await phone.locator('.tl-name', { hasText: 'Build the onboarding flow' }).click()
  await phone.getByRole('checkbox', { name: 'Welcome tour' }).waitFor()
  await phone.screenshot({ path: path.join(outDir, 'card-checklist-phone.png') })
  await phone.getByText('CAB-1').scrollIntoViewIfNeeded()
  await phone.screenshot({ path: path.join(outDir, 'card-jira-phone.png') })
  console.log('shots ok')
} finally {
  await browser.close()
  server.kill('SIGTERM')
  await new Promise((resolve) => mock.close(() => resolve()))
}
