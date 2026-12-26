import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const port = Number(process.env.WAYPOINT_E2E_PORT ?? 3099)
const password = 'e2e-site-password'
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waypoint-e2e-'))
const outDir = path.resolve('e2e/output')
fs.mkdirSync(outDir, { recursive: true })
const failures = []

function fail(message) {
  failures.push(message)
  console.error('FAIL', message)
}

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.mjs'], {
  env: {
    ...process.env,
    WAYPOINT_PASSWORD: password,
    WAYPOINT_DATA_DIR: dataDir,
    WAYPOINT_PORT: String(port),
    WAYPOINT_HOST: '127.0.0.1',
    WAYPOINT_SEED: 'sample',
    WAYPOINT_DUE_JOB_MINUTES: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
server.stdout.on('data', (chunk) => {
  serverLog += chunk.toString()
})
server.stderr.on('data', (chunk) => {
  serverLog += chunk.toString()
})

const base = `http://127.0.0.1:${port}`

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${base}/healthz`)
      if (res.ok) return
    } catch {
      /* starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`server did not start\n${serverLog}`)
}

function stopServer() {
  server.kill('SIGTERM')
}

const browser = await chromium.launch({
  executablePath: process.env.WAYPOINT_CHROME || '/usr/local/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  await waitForServer()
  const open = await fetch(`${base}/api/boards`)
  if (open.status !== 401) fail(`boards without a session returned ${open.status}`)

  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', (err) => fail(`page error: ${err.message}`))

  await page.goto(base)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: /Avery Chen/ }).click()
  await page.getByRole('heading', { name: 'Waypoint Workspace' }).waitFor()

  await page.locator('a.board-tile', { hasText: 'Product Launch Demo' }).click()
  await page.getByRole('heading', { name: 'Product Launch Demo' }).waitFor()
  await page.locator('article.card', { hasText: 'Build the onboarding flow' }).waitFor()
  await page.screenshot({ path: path.join(outDir, 'board.png') })

  const listOf = (title) =>
    page.locator('section.list', { has: page.locator('article.card', { hasText: title }) }).locator('header h3')

  const beforeKey = await listOf('Prepare the launch announcement').innerText()
  await page.locator('article.card', { hasText: 'Prepare the launch announcement' }).focus()
  await page.keyboard.press('Alt+ArrowRight')
  await page.waitForTimeout(400)
  const afterKey = await listOf('Prepare the launch announcement').innerText()
  if (beforeKey === afterKey) fail(`keyboard move stayed in ${beforeKey}`)
  else console.log('keyboard', beforeKey, '->', afterKey)
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.waitForTimeout(300)

  const grip = page.locator('article.card', { hasText: 'Launch must work on phones and desktops' }).getByRole('button', { name: /Drag Launch must work on phones and desktops/ })
  const wip = page.locator('section.list', { has: page.getByRole('heading', { name: 'WIP', exact: true }) })
  const gripBox = await grip.boundingBox()
  const wipBox = await wip.boundingBox()
  if (!gripBox || !wipBox) fail('could not measure a drag')
  else {
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(wipBox.x + wipBox.width / 2, wipBox.y + 180, { steps: 15 })
    await page.mouse.up()
    await page.waitForTimeout(400)
    const landed = await listOf('Launch must work on phones and desktops').innerText()
    console.log('mouse drag ->', landed)
    if (landed !== 'WIP') fail(`mouse drag landed in ${landed}`)
    await page.getByRole('button', { name: 'Undo' }).click()
    await page.waitForTimeout(300)
  }

  await page.locator('article.card', { hasText: 'Build the onboarding flow' }).click()
  await page.getByRole('dialog', { name: 'Build the onboarding flow' }).waitFor()
  await page.getByText('Build checklist').waitFor()
  await page.screenshot({ path: path.join(outDir, 'card.png') })
  const item = page.getByRole('checkbox', { name: 'Welcome tour' })
  const was = await item.isChecked()
  await item.click()
  await page.waitForTimeout(300)
  if ((await item.isChecked()) === was) fail('checklist did not toggle')
  await page.getByPlaceholder(/Write a comment/).fill('Looks good @sam')
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await page.locator('.comment', { hasText: 'Looks good' }).waitFor()
  await page.getByLabel('Close card').click()

  await page.locator('nav').getByRole('link', { name: 'Search' }).click()
  await page.getByLabel('Search text').fill('onboarding')
  await page.locator('.result', { hasText: 'Build the onboarding flow' }).waitFor()
  await page.screenshot({ path: path.join(outDir, 'search.png') })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('nav').getByRole('link', { name: 'Boards' }).click()
  await page.locator('a.board-tile', { hasText: 'Product Launch Demo' }).click()
  await page.getByRole('heading', { name: 'Product Launch Demo' }).waitFor()
  await page.getByText('Swipe sideways').waitFor()
  await page.screenshot({ path: path.join(outDir, 'phone.png') })

  await page.setViewportSize({ width: 1440, height: 960 })
  await page.locator('section.list header', { hasText: 'To Do' }).getByRole('button', { name: /Drag list To Do/ }).scrollIntoViewIfNeeded()
  const touchGrip = page.locator('article.card', { hasText: 'Write the help center articles' }).getByRole('button', { name: /Drag Write the help center/ })
  const review = page.locator('section.list', { has: page.getByRole('heading', { name: 'Ready for Review', exact: true }) })
  await review.scrollIntoViewIfNeeded()
  const from = await touchGrip.boundingBox()
  const to = await review.boundingBox()
  if (!from || !to) fail('could not measure a touch drag')
  else {
    const session = await page.context().newCDPSession(page)
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2, id: 1 }
    const end = { x: to.x + to.width / 2, y: to.y + 150 }
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    for (let step = 1; step <= 10; step++) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: start.x + ((end.x - start.x) * step) / 10, y: start.y + ((end.y - start.y) * step) / 10, id: 1 }],
      })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(500)
    const landed = await listOf('Write the help center articles').innerText()
    console.log('touch drag ->', landed)
    if (landed !== 'Ready for Review') fail(`touch drag landed in ${landed}`)
  }

  const gate = await page.request.get(`${base}/api/boards`)
  if (gate.status() !== 200) fail(`signed-in boards returned ${gate.status()}`)
  console.log('shots', fs.readdirSync(outDir).join(', '))
} finally {
  await browser.close()
  stopServer()
  fs.rmSync(dataDir, { recursive: true, force: true })
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('e2e ok')
