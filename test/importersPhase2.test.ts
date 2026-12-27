import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  airtableAdapter,
  clickupAdapter,
  detectAdapter,
  jiraAdapter,
  parseSmartsheetPredecessors,
  smartsheetAdapter,
} from '../src/server/importers'
import { viewPresetLabels } from '../src/shared/viewPresets'
import { api, asUser, json, makeApp } from './helpers'

/** Minimal valid OOXML .xlsx generator using Node's built-in zlib (zero external deps). */
function makeMinimalXlsx(sheets: Array<{ name: string; rows: string[][] }>): Uint8Array {
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[i] = c >>> 0
  }
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const colLetter = (n: number): string => {
    let out = ''
    let x = n + 1
    while (x > 0) {
      const rem = (x - 1) % 26
      out = String.fromCharCode(65 + rem) + out
      x = Math.floor((x - 1) / 26)
    }
    return out
  }

  const sharedStrings: string[] = []
  const ssIndex = new Map<string, number>()
  const intern = (s: string): number => {
    let idx = ssIndex.get(s)
    if (idx === undefined) {
      idx = sharedStrings.length
      sharedStrings.push(s)
      ssIndex.set(s, idx)
    }
    return idx
  }

  const entries: Array<{ name: string; data: Uint8Array }> = []
  const enc = new TextEncoder()
  const workbookSheetsXml: string[] = []
  const relsXml: string[] = []

  sheets.forEach((sheet, sIdx) => {
    const num = sIdx + 1
    workbookSheetsXml.push('<sheet name="' + esc(sheet.name) + '" sheetId="' + num + '" r:id="rId' + num + '"/>')
    relsXml.push(
      '<Relationship Id="rId' +
        num +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
        num +
        '.xml"/>',
    )
    const rowXml = sheet.rows
      .map((row, rIdx) => {
        const cells = row
          .map((val, cIdx) => {
            if (!val) return ''
            const ref = colLetter(cIdx) + (rIdx + 1)
            const idx = intern(val)
            return '<c r="' + ref + '" t="s"><v>' + idx + '</v></c>'
          })
          .filter(Boolean)
          .join('')
        return '<row r="' + (rIdx + 1) + '">' + cells + '</row>'
      })
      .join('')
    entries.push({
      name: 'xl/worksheets/sheet' + num + '.xml',
      data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>' + rowXml + '</sheetData></worksheet>'),
    })
  })

  entries.push({
    name: 'xl/sharedStrings.xml',
    data: enc.encode(
      '<?xml version="1.0" encoding="UTF-8"?><sst>' +
        sharedStrings.map((s) => '<si><t>' + esc(s) + '</t></si>').join('') +
        '</sst>',
    ),
  })
  entries.push({
    name: 'xl/workbook.xml',
    data: enc.encode(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        workbookSheetsXml.join('') +
        '</sheets></workbook>',
    ),
  })
  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: enc.encode(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships>' + relsXml.join('') + '</Relationships>',
    ),
  })

  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name)
    const compressed = deflateRawSync(entry.data)
    const crc = crc32(entry.data)

    const lh = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(lh.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, 8, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, entry.data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lh.set(nameBytes, 30)

    const ch = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(ch.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 8, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, entry.data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    ch.set(nameBytes, 46)

    localParts.push(lh, compressed)
    centralParts.push(ch)
    offset += lh.length + compressed.length
  }

  const cdSize = centralParts.reduce((n, p) => n + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const total = offset + cdSize + eocd.length
  const out = new Uint8Array(total)
  let p = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, p)
    p += part.length
  }
  return out
}

const JIRA_CSV = [
  'Issue key,Summary,Issue Type,Status,Priority,Assignee,Reporter,Created,Updated,Start date,Due date,Parent,Labels,Labels,Comment,Comment,Outward issue link (Blocks),Outward issue link (Relates),Custom field (Story Points),Description',
  'WS-1,Launch Platform,Epic,In Progress,High,alice@example.com,bob@example.com,2026-11-01,2026-11-15,2026-11-02,2026-12-01,,release,q4,"2026-11-05 09:00;alice@example.com;Kickoff complete","Plain follow-up note",,,13,Top-level launch epic',
  'WS-2,Build API Auth,Story,To Do,Highest,bob@example.com,alice@example.com,2026-11-02,2026-11-10,2026-11-03,2026-11-20,WS-1,backend,security,"2026-11-06 11:30;bob@example.com;Working on OIDC",,WS-3,WS-1,5,Implement scoped tokens',
  'WS-3,Publish SDK,Task,Done,Medium,alice@example.com,bob@example.com,2026-11-03,2026-11-25,2026-11-21,2026-11-30,WS-1,sdk,,, , ,WS-2,3,Ship TypeScript SDK',
].join('\n')

const CLICKUP_CSV = [
  'Task ID,Task Name,Task Content,Status,List Name,Assignees,Priority,Start Date,Due Date,Tags,Parent ID,Checklists,Waiting On,Blocking,Budget (number),Region (drop down)',
  'cu_1,Design Onboarding,Draft flow specs,In Progress,Growth Q1,"[Alice Smith, Bob Jones]",High,2026-12-01,2026-12-10,"[ux, onboarding]",,"[x] Wireframes; [ ] Copy review",,cu_2,12000,North America',
  'cu_2,Implement Wizard,Build React screens,To Do,Growth Q1,[Bob Jones],Urgent,1765411200000,2026-12-20,[frontend],cu_1,"[ ] Step 1; [ ] Step 2",cu_1,,18500,Europe',
  'cu_3,QA Smoke Pass,Verify happy paths,Complete,Growth Q1,[Alice Smith],Low,2026-12-21,2026-12-23,[qa],, ,cu_2,,4000,North America',
].join('\n')

const SMARTSHEET_ROWS = [
  ['Task Name', 'Status', 'Start', 'Finish', 'Duration', '% Complete', 'Predecessors', 'Assigned To', 'Comments', 'Notes', 'Department'],
  ['Site Survey', 'Complete', '2026-12-01', '2026-12-03', '3d', '100%', '', 'dana@example.com', 'Survey signed off', 'Initial site walk', 'Ops'],
  ['Permit Filing', 'In Progress', '2026-12-04', '2026-12-08', '5d', '0.5', '1FS', 'evan@example.com', '', 'City permit packet', 'Legal'],
  ['Kickoff Milestone', 'Not Started', '2026-12-08', '2026-12-08', '0d', '0%', '2SS+2d, 1FF-1d', 'dana@example.com', 'Ready for gate', 'Zero-day milestone', 'Ops'],
  ['Final Inspection', 'Not Started', '2026-12-15', '2026-12-16', '2d', '0%', '3SF+1w', 'evan@example.com', '', 'Sign-off check', 'QA'],
]

const SMARTSHEET_CSV = SMARTSHEET_ROWS.map((r) =>
  r.map((c) => (c.includes(',') ? '"' + c + '"' : c)).join(','),
).join('\n')

const AIRTABLE_CSV = [
  'Name,Status,Owner,Start Date,Due Date,Tags,Notes,Budget,Approved,Spec URL,Channel',
  'Q1 Launch Post,In Review,Maya Lin,2026-12-01,2026-12-12,"marketing, blog",Coordinate with PR,$2500,true,https://woodstack.ai/blog,Web',
  'Customer Case Study,Published,Sam Park,2026-11-15,2026-11-30,case-study,Final PDF approved,$1200,yes,https://woodstack.ai/customers,Email',
  'Pricing Refresh,Draft,Maya Lin,2026-12-05,2026-12-18,product,Update comparison table,$800,false,https://woodstack.ai/pricing,Web',
].join('\n')

describe('Phase 2 competitor importers (Jira, ClickUp, Smartsheet, Airtable)', () => {
  it('registers familiar view presets for all Phase 2 sources', () => {
    expect(viewPresetLabels('jira')).toMatchObject({ listSingular: 'Status', cardSingular: 'Issue', defaultView: 'board' })
    expect(viewPresetLabels('clickup')).toMatchObject({ listSingular: 'Status', cardSingular: 'Task', defaultView: 'board' })
    expect(viewPresetLabels('smartsheet')).toMatchObject({ listSingular: 'Phase', cardSingular: 'Row', defaultView: 'gantt' })
    expect(viewPresetLabels('airtable')).toMatchObject({ listSingular: 'Group', cardSingular: 'Record', defaultView: 'table' })
  })

  it('parses Smartsheet predecessor notation (FS/SS/FF/SF + lag + multi)', () => {
    expect(parseSmartsheetPredecessors('3')).toEqual([{ row: 3, depType: 'FS', lagDays: 0 }])
    expect(parseSmartsheetPredecessors('3FS')).toEqual([{ row: 3, depType: 'FS', lagDays: 0 }])
    expect(parseSmartsheetPredecessors('3SS+2d')).toEqual([{ row: 3, depType: 'SS', lagDays: 2 }])
    expect(parseSmartsheetPredecessors('3FF-1d')).toEqual([{ row: 3, depType: 'FF', lagDays: -1 }])
    expect(parseSmartsheetPredecessors('3, 5SF+1w')).toEqual([
      { row: 3, depType: 'FS', lagDays: 0 },
      { row: 5, depType: 'SF', lagDays: 7 },
    ])
  })

  it('auto-detects Jira, ClickUp, Smartsheet (CSV + XLSX), and Airtable without collisions', () => {
    expect(detectAdapter({ filename: 'export.csv', content: JIRA_CSV })?.id).toBe('jira')
    expect(detectAdapter({ filename: 'export.csv', content: CLICKUP_CSV })?.id).toBe('clickup')
    expect(detectAdapter({ filename: 'schedule.csv', content: SMARTSHEET_CSV })?.id).toBe('smartsheet')
    const ssXlsx = makeMinimalXlsx([{ name: 'Build Schedule', rows: SMARTSHEET_ROWS }])
    expect(detectAdapter({ filename: 'schedule.xlsx', content: ssXlsx })?.id).toBe('smartsheet')
    expect(detectAdapter({ filename: 'Content Calendar-Grid view.csv', content: AIRTABLE_CSV })?.id).toBe('airtable')
  })

  it('imports Jira CSV with repeated Labels/Comment/Blocks/Relates columns, parents, custom fields, and undo', async () => {
    const bundle = jiraAdapter.normalize(JIRA_CSV, { filename: 'jira-ws.csv' })
    const b = bundle.boards[0]
    expect(b.lists.map((l) => l.name)).toEqual(['In Progress', 'To Do', 'Done'])
    expect(b.cards).toHaveLength(3)
    expect(b.cards[1].parentCardSourceId).toBe('WS-1')
    expect(b.cards[2].parentCardSourceId).toBe('WS-1')
    // Repeated Labels columns both captured
    expect(b.labels.map((l) => l.name)).toEqual(expect.arrayContaining(['release', 'q4', 'backend', 'security', 'sdk', 'High', 'Epic']))
    // Repeated Comment columns both captured
    expect(b.comments).toHaveLength(3)
    expect(b.comments[0]).toMatchObject({ authorName: 'alice@example.com', text: 'Kickoff complete' })
    expect(b.comments[1]).toMatchObject({ text: 'Plain follow-up note' })
    // Blocks -> FS dependency, Relates -> card_links
    expect(b.dependencies).toEqual([{ predecessorSourceId: 'WS-2', successorSourceId: 'WS-3', depType: 'FS' }])
    expect(b.links).toHaveLength(2)
    expect(b.customFields.map((f) => f.name)).toEqual(expect.arrayContaining(['Story Points', 'Priority', 'Issue Type']))

    const t = makeApp()
    try {
      const cookie = await asUser(t.app, t.password, 'Admin User', 'admin1')
      const preview = await api(t.app, cookie, '/api/import/v2/preview', json({ content: JIRA_CSV, filename: 'jira-ws.csv' }))
      expect(preview.status).toBe(200)
      expect(preview.data.sourceKind).toBe('jira')
      expect(preview.data.totals).toMatchObject({ boards: 1, lists: 3, cards: 3, subtasks: 2, comments: 3, dependencies: 1 })

      const committed = await api(t.app, cookie, '/api/import/v2/commit', json({ content: JIRA_CSV, filename: 'jira-ws.csv' }))
      expect(committed.status).toBe(201)
      expect(committed.data.sourceKind).toBe('jira')
      const boardId = committed.data.boards[0].boardId as string

      const snap = await api(t.app, cookie, '/api/boards/' + boardId)
      expect(snap.status).toBe(200)
      expect(snap.data.board.viewPreset).toBe('jira')
      expect(snap.data.dependencies).toHaveLength(1)
      expect(snap.data.dependencies[0].depType).toBe('FS')

      const linkRows = t.ctx.db.all<{ id: string }>('SELECT id FROM card_links')
      expect(linkRows).toHaveLength(2)

      // Undo cleans up board, cards, dependencies, and links
      const undone = await api(t.app, cookie, '/api/import/jobs/' + committed.data.jobId + '/undo', { method: 'POST' })
      expect(undone.status).toBe(200)
      expect(t.ctx.db.all<{ id: string }>('SELECT id FROM boards WHERE id = ?', [boardId])).toHaveLength(0)
      expect(t.ctx.db.all<{ id: string }>('SELECT id FROM card_links')).toHaveLength(0)
    } finally {
      t.cleanup()
    }
  })

  it('imports ClickUp CSV with subtasks, checklists, dependencies, tags, custom fields, and undo', async () => {
    const bundle = clickupAdapter.normalize(CLICKUP_CSV, { filename: 'clickup.csv' })
    const b = bundle.boards[0]
    expect(b.name).toBe('Growth Q1')
    expect(b.cards).toHaveLength(3)
    expect(b.cards[1].parentCardSourceId).toBe('cu_1')
    expect(b.cards[1].start).toBeTruthy()
    expect(b.checklists).toHaveLength(2)
    expect(b.checklists[0].items[0]).toMatchObject({ name: 'Wireframes', checked: true })
    expect(b.checklists[0].items[1]).toMatchObject({ name: 'Copy review', checked: false })
    expect(b.dependencies).toHaveLength(2)
    expect(b.customFields.find((f) => f.name === 'Budget')?.fieldType).toBe('number')
    expect(b.customFields.find((f) => f.name === 'Region')?.fieldType).toBe('select')

    const t = makeApp()
    try {
      const cookie = await asUser(t.app, t.password, 'Admin User', 'admin1')
      const committed = await api(
        t.app,
        cookie,
        '/api/import/v2/commit',
        json({ source: 'clickup', content: CLICKUP_CSV, filename: 'clickup.csv' }),
      )
      expect(committed.status).toBe(201)
      expect(committed.data.counts).toMatchObject({ boards: 1, lists: 3, cards: 3, subtasks: 1, checklists: 2, dependencies: 2 })

      const undone = await api(t.app, cookie, '/api/import/jobs/' + committed.data.jobId + '/undo', { method: 'POST' })
      expect(undone.status).toBe(200)
    } finally {
      t.cleanup()
    }
  })

  it('imports Smartsheet CSV and binary .xlsx with FS/SS/FF/SF + lag predecessors, % complete, milestones, and auto-detect multipart upload', async () => {
    const csvBundle = smartsheetAdapter.normalize(SMARTSHEET_CSV, { filename: 'site-build.csv' })
    expect(csvBundle.boards[0].dependencies).toEqual([
      { predecessorSourceId: 'ss_row_1', successorSourceId: 'ss_row_2', depType: 'FS', lagDays: 0 },
      { predecessorSourceId: 'ss_row_2', successorSourceId: 'ss_row_3', depType: 'SS', lagDays: 2 },
      { predecessorSourceId: 'ss_row_1', successorSourceId: 'ss_row_3', depType: 'FF', lagDays: -1 },
      { predecessorSourceId: 'ss_row_3', successorSourceId: 'ss_row_4', depType: 'SF', lagDays: 7 },
    ])
    expect(csvBundle.boards[0].cards[0].percentComplete).toBe(100)
    expect(csvBundle.boards[0].cards[1].percentComplete).toBe(50)
    expect(csvBundle.boards[0].cards[2].isMilestone).toBe(true)

    const xlsxBytes = makeMinimalXlsx([{ name: 'Master Schedule', rows: SMARTSHEET_ROWS }])
    const t = makeApp()
    try {
      const cookie = await asUser(t.app, t.password, 'Admin User', 'admin1')

      // Multipart auto-detect preview (no explicit source field)
      const prevForm = new FormData()
      prevForm.append('file', new File([xlsxBytes as BlobPart], 'master-schedule.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const preview = await api(t.app, cookie, '/api/import/v2/preview', { method: 'POST', body: prevForm })
      expect(preview.status).toBe(200)
      expect(preview.data.sourceKind).toBe('smartsheet')
      expect(preview.data.totals).toMatchObject({ boards: 1, cards: 4, dependencies: 4 })

      const commitForm = new FormData()
      commitForm.append('file', new File([xlsxBytes as BlobPart], 'master-schedule.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const committed = await api(t.app, cookie, '/api/import/v2/commit', { method: 'POST', body: commitForm })
      expect(committed.status).toBe(201)
      expect(committed.data.boards[0]).toMatchObject({ defaultView: 'gantt', viewPreset: 'smartsheet' })

      const boardId = committed.data.boards[0].boardId as string
      const deps = t.ctx.db.all<{ dep_type: string; lag_days: number }>(
        'SELECT dep_type, lag_days FROM card_dependencies WHERE board_id = ? ORDER BY rowid',
        [boardId],
      )
      expect(deps).toEqual([
        { dep_type: 'FS', lag_days: 0 },
        { dep_type: 'SS', lag_days: 2 },
        { dep_type: 'FF', lag_days: -1 },
        { dep_type: 'SF', lag_days: 7 },
      ])

      const milestone = t.ctx.db.get<{ is_milestone: number; percent_complete: number }>(
        'SELECT is_milestone, percent_complete FROM cards WHERE board_id = ? AND title = ?',
        [boardId, 'Kickoff Milestone'],
      )
      expect(milestone).toEqual({ is_milestone: 1, percent_complete: 0 })

      const undone = await api(t.app, cookie, '/api/import/jobs/' + committed.data.jobId + '/undo', { method: 'POST' })
      expect(undone.status).toBe(200)
    } finally {
      t.cleanup()
    }
  })

  it('imports Airtable Table CSV preset with typed custom fields, Table default view, and undo', async () => {
    const bundle = airtableAdapter.normalize(AIRTABLE_CSV, { filename: 'Content Calendar-Grid view.csv' })
    const b = bundle.boards[0]
    expect(b.name).toBe('Content Calendar')
    expect(b.defaultView).toBe('table')
    expect(b.viewPreset).toBe('airtable')
    expect(b.customFields.find((f) => f.name === 'Budget')?.fieldType).toBe('number')
    expect(b.customFields.find((f) => f.name === 'Approved')?.fieldType).toBe('checkbox')
    expect(b.customFields.find((f) => f.name === 'Spec URL')?.fieldType).toBe('url')
    expect(b.customFields.find((f) => f.name === 'Channel')?.fieldType).toBe('select')

    const t = makeApp()
    try {
      const cookie = await asUser(t.app, t.password, 'Admin User', 'admin1')
      const committed = await api(
        t.app,
        cookie,
        '/api/import/v2/commit',
        json({ content: AIRTABLE_CSV, filename: 'Content Calendar-Grid view.csv' }),
      )
      expect(committed.status).toBe(201)
      expect(committed.data.sourceKind).toBe('airtable')
      expect(committed.data.boards[0]).toMatchObject({ defaultView: 'table', viewPreset: 'airtable' })
      expect(committed.data.counts).toMatchObject({ boards: 1, lists: 3, cards: 3, customFields: 4 })

      const undone = await api(t.app, cookie, '/api/import/jobs/' + committed.data.jobId + '/undo', { method: 'POST' })
      expect(undone.status).toBe(200)
    } finally {
      t.cleanup()
    }
  })

  it('enforces RBAC and writes audit log entries for Phase 2 imports and undo', async () => {
    const t = makeApp()
    try {
      const anonPreview = await t.app.request('/api/import/v2/preview', json({ content: JIRA_CSV }))
      expect(anonPreview.status).toBe(401)
      const anonCommit = await t.app.request('/api/import/v2/commit', json({ content: JIRA_CSV }))
      expect(anonCommit.status).toBe(401)

      await asUser(t.app, t.password, 'Admin User', 'admin1')
      const alice = await asUser(t.app, t.password, 'Alice Member', 'alice')
      const bob = await asUser(t.app, t.password, 'Bob Member', 'bob')

      // Non-admin cannot auto-create member profiles
      const deniedCreate = await api(t.app, alice, '/api/import/v2/commit', json({ content: AIRTABLE_CSV, filename: 'tracker.csv' }))
      expect(deniedCreate.status).toBe(403)

      // Non-admin can commit when leaving unmapped people unassigned
      const committed = await api(
        t.app,
        alice,
        '/api/import/v2/commit',
        json({ content: AIRTABLE_CSV, filename: 'tracker.csv', members: { at_m_1: 'skip', at_m_2: 'skip' } }),
      )
      expect(committed.status).toBe(201)
      const jobId = committed.data.jobId as string

      // Bob cannot undo Alice's import job
      const forbiddenUndo = await api(t.app, bob, '/api/import/jobs/' + jobId + '/undo', { method: 'POST' })
      expect(forbiddenUndo.status).toBe(403)

      // Alice can undo her own import job
      const okUndo = await api(t.app, alice, '/api/import/jobs/' + jobId + '/undo', { method: 'POST' })
      expect(okUndo.status).toBe(200)

      const auditActions = t.ctx.db
        .all<{ action: string }>('SELECT action FROM admin_audit_log ORDER BY created_at')
        .map((r) => r.action)
      expect(auditActions).toContain('import_committed')
      expect(auditActions).toContain('import_rolled_back')
    } finally {
      t.cleanup()
    }
  })
})
