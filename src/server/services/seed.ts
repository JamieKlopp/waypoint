import type { Ctx } from '../context'
import { sketchBmp } from '../util/bmp'
import { addFile, addLink } from './attachments'
import { addBoardMember, createBoard, setStar } from './boards'
import { createCard, updateCard } from './cards'
import { createCheckItem, createChecklist, updateCheckItem } from './checklists'
import { addComment } from './comments'
import { createMember } from './members'
import { runDueJob } from './notifications'
import { createDependency } from './timeline'
import type { Actor, MemberRow } from './rows'

/**
 * Generic demo workspace: a "Product Launch Demo" board with Kanban lists, dated tasks,
 * and dependencies for the Timeline and Gantt views. Every name and card is invented.
 */
export async function seedSample(ctx: Ctx): Promise<string> {
  const existing = ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM members WHERE workspace_id = ?', [ctx.workspaceId])!.n
  if (existing > 0) return 'Workspace already has people; sample boards were left untouched.'

  const avery = createMember(ctx, { displayName: 'Avery Chen', username: 'avery', role: 'admin' })
  const riley = createMember(ctx, { displayName: 'Riley Okonkwo', username: 'riley' })
  const sam = createMember(ctx, { displayName: 'Sam Patel', username: 'sam' })
  const quinn = createMember(ctx, { displayName: 'Quinn Alvarez', username: 'quinn' })
  const as = (member: MemberRow): Actor => ({ member, clientId: null })
  const actor = as(avery)
  const day = (d: number) => new Date(ctx.now().getTime() + d * 86_400_000).toISOString()

  const board = createBoard(ctx, actor, {
    title: 'Product Launch Demo',
    template: 'standard',
    color: 'teal',
    visibility: 'workspace',
    description: 'A sample product launch. Every card, person, and date here is invented.',
  })
  for (const person of [riley, sam, quinn]) addBoardMember(ctx, actor, board.id, person.id)
  setStar(ctx, actor, board.id, true)
  const lists = listIds(ctx, board.id)

  const task = (
    list: string,
    title: string,
    opts: { members?: MemberRow[]; start?: number; due?: number; description?: string; done?: boolean } = {},
  ) => {
    const card = createCard(ctx, actor, lists[list], { title, memberIds: (opts.members ?? []).map((m) => m.id) })
    const patch: Record<string, unknown> = {}
    if (opts.start !== undefined) patch.startAt = day(opts.start)
    if (opts.due !== undefined) patch.dueAt = day(opts.due)
    if (opts.description) patch.description = opts.description
    if (opts.done) patch.dueComplete = true
    if (Object.keys(patch).length) updateCard(ctx, actor, card.id, patch)
    return card
  }

  const research = task('Done', 'Interview ten customers about the current workflow', { members: [riley], start: -30, due: -22, done: true })
  const requirements = task('Done', 'Write the launch requirements', { members: [avery], start: -21, due: -16, done: true })
  const design = task('Ready for Review', 'Design the new onboarding screens', {
    members: [quinn],
    start: -15,
    due: -2,
    description: 'First draft is ready for review. @riley please check the copy.',
  })
  const build = task('WIP', 'Build the onboarding flow', { members: [sam], start: -1, due: 12 })
  const pricing = task('WIP', 'Finalize launch pricing', { members: [avery], start: 0, due: 6 })
  const docs = task('To Do', 'Write the help center articles', { members: [riley], start: 8, due: 16 })
  const beta = task('To Do', 'Run the beta with early customers', { members: [sam, riley], start: 13, due: 24 })
  const campaign = task('To Do', 'Prepare the launch announcement', { members: [quinn], start: 17, due: 26 })
  const launch = task('To Do', 'Launch day', { members: [avery], start: 28, due: 28 })
  task('Assumptions and Requirements', 'Launch must work on phones and desktops')
  task('Assumptions and Requirements', 'Support existing customer accounts without migration')
  const refs = task('Collateral', 'Collect screenshots and brand assets')
  await addFile(ctx, actor, refs.id, { name: 'launch-sketch.bmp', bytes: sketchBmp('spruce'), claimedType: 'image/bmp' })
  await addLink(ctx, actor, refs.id, { url: 'https://example.com/launch/notes', name: 'Launch notes' })

  const checks = createChecklist(ctx, actor, build.id, { title: 'Build checklist' })
  const items = ['Sign-up step', 'Welcome tour', 'Sample data', 'Empty states'].map((text) => createCheckItem(ctx, actor, checks.id, { text }))
  updateCheckItem(ctx, as(sam), items[0].id, { checked: true })
  updateCheckItem(ctx, actor, items[1].id, { assigneeId: sam.id, dueAt: day(5) })
  addComment(ctx, as(quinn), design.id, 'Updated the welcome screen spacing. @sam the specs are attached to the design file.')

  const dep = (pred: { id: string }, succ: { id: string }, depType: 'FS' | 'SS' | 'FF' | 'SF' = 'FS', lagDays = 0) => {
    try {
      createDependency(ctx, actor, board.id, { predecessorCardId: pred.id, successorCardId: succ.id, depType, lagDays })
    } catch (err) {
      console.warn('sample dependency skipped:', err instanceof Error ? err.message : err)
    }
  }
  dep(research, requirements)
  dep(requirements, design)
  dep(design, build)
  dep(build, beta)
  dep(pricing, campaign, 'SS', 2)
  dep(docs, launch)
  dep(beta, launch)
  dep(campaign, launch)

  const team = createBoard(ctx, actor, {
    title: 'Team Operations',
    template: 'standard',
    color: 'cobalt',
    visibility: 'private',
    description: 'A private sample board shared by Avery and Quinn.',
  })
  addBoardMember(ctx, actor, team.id, quinn.id)
  const teamLists = listIds(ctx, team.id)
  createCard(ctx, actor, teamLists['To Do'], { title: 'Plan the quarterly team offsite', memberIds: [quinn.id] })
  createCard(ctx, actor, teamLists.WIP, { title: 'Update the on-call rotation' })
  createCard(ctx, as(quinn), teamLists.Done, { title: 'Renew the team software licenses' })

  runDueJob(ctx)
  return 'Sample workspace created: Avery Chen, Riley Okonkwo, Sam Patel, and Quinn Alvarez.'
}

function listIds(ctx: Ctx, boardId: string): Record<string, string> {
  const rows = ctx.db.all<{ id: string; title: string }>('SELECT id, title FROM lists WHERE board_id = ? AND archived_at IS NULL', [boardId])
  return Object.fromEntries(rows.map((row) => [row.title, row.id]))
}
