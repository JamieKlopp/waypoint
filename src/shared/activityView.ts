import type { ActivityEntry } from './types'

/** Compact stamp for a collapsed activity row, in the viewer's local time.
 *  Today: just the time ("8:49 PM"). Earlier this year: just the date ("Dec 23").
 *  An earlier year: the date with the year ("Dec 23, 2025"). */
export function activityStamp(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  if (sameLocalDay(date, now)) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date)
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date)
}

/** Full date and exact time, shown inside an expanded activity row. */
export function activityFullStamp(iso: string, locale?: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date)
}

export function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export type ActivityIcon =
  | 'move'
  | 'label'
  | 'check'
  | 'calendar'
  | 'attach'
  | 'edit'
  | 'comment'
  | 'plus'
  | 'trash'
  | 'user'
  | 'archive'
  | 'link'
  | 'board'

export type ActivityTone = 'add' | 'remove' | 'change' | 'move' | 'done' | 'neutral'

export interface ActivityLook {
  icon: ActivityIcon
  tone: ActivityTone
}

export function activityLook(type: string, data: Record<string, unknown> = {}): ActivityLook {
  if (type.startsWith('label_') || type.startsWith('card_label')) {
    return { icon: 'label', tone: type.endsWith('removed') ? 'remove' : 'add' }
  }
  if (type === 'checkitem_checked') return { icon: 'check', tone: 'done' }
  if (type === 'checkitem_unchecked') return { icon: 'check', tone: 'change' }
  if (type.startsWith('checkitem_') || type.startsWith('checklist_')) {
    if (type.endsWith('_removed')) return { icon: type.startsWith('checklist_') ? 'check' : 'trash', tone: 'remove' }
    if (type.endsWith('_added')) return { icon: data.restored ? 'check' : 'plus', tone: 'add' }
    if (type === 'checkitem_assigned') return { icon: 'user', tone: 'change' }
    if (type === 'checkitem_start' || type === 'checkitem_due') return { icon: 'calendar', tone: 'change' }
    return { icon: 'check', tone: 'change' }
  }
  if (type === 'attachment_added') return { icon: 'attach', tone: 'add' }
  if (type === 'attachment_removed') return { icon: 'attach', tone: 'remove' }
  if (type === 'card_due' || type === 'card_start' || type === 'card_complete') return { icon: 'calendar', tone: type === 'card_complete' && data.complete ? 'done' : 'change' }
  if (type.startsWith('comment_')) return { icon: 'comment', tone: type === 'comment_deleted' ? 'remove' : type === 'comment_added' ? 'add' : 'change' }
  if (type.includes('member') || type === 'checkitem_assigned') {
    return { icon: 'user', tone: type.endsWith('removed') ? 'remove' : type.endsWith('added') ? 'add' : 'change' }
  }
  if (type === 'card_moved' || type === 'card_moved_in' || type === 'card_moved_out' || type === 'list_moved') return { icon: 'move', tone: 'move' }
  if (type.endsWith('_deleted') || type.endsWith('_removed') || type === 'card_unlinked' || type === 'jira_unlinked') return { icon: 'trash', tone: 'remove' }
  if (type.endsWith('_archived')) return { icon: 'archive', tone: 'remove' }
  if (type.endsWith('_restored')) return { icon: 'archive', tone: 'add' }
  if (type.endsWith('_created') || type.endsWith('_added') || type === 'card_copied' || type === 'board_copied' || type === 'card_linked' || type.startsWith('jira_')) {
    return { icon: type.includes('link') || type.startsWith('jira_') ? 'link' : 'plus', tone: 'add' }
  }
  if (type.startsWith('board_')) return { icon: 'board', tone: 'change' }
  if (type === 'card_description' || type.endsWith('_renamed') || type === 'card_cover' || type === 'card_miro' || type === 'template_saved') {
    return { icon: 'edit', tone: 'change' }
  }
  return { icon: 'edit', tone: 'neutral' }
}

export interface ActivityChange {
  label: string
  /** Text shown for the previous value. Undefined means this row is not a before/after pair. */
  before?: string
  after?: string
  /** A single descriptive value when there is no before/after pair. */
  value?: string
  beforeColor?: string | null
  afterColor?: string | null
  color?: string | null
}

type Data = Record<string, unknown>

function obj(data: Data, key: string): Data | null {
  const v = data[key]
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : null
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

function named(data: Data, key: string): string {
  const o = obj(data, key)
  if (!o) return typeof data[key] === 'string' ? (data[key] as string) : ''
  return str(o.title) ?? str(o.name) ?? ''
}

function has(data: Data, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(data, key)
}

/** Reads a before/after pair, preferring the newer before/after keys and falling back to the older from/to keys. */
function pair(data: Data, beforeKey = 'before', afterKey = 'after'): { before: unknown; after: unknown } | null {
  if (has(data, beforeKey) || has(data, afterKey)) return { before: data[beforeKey], after: data[afterKey] }
  if (has(data, 'from') || has(data, 'to')) return { before: data.from, after: data.to }
  return null
}

function dateText(v: unknown, locale?: string): string {
  if (v === null || v === undefined || v === '') return 'None'
  if (typeof v !== 'string') return String(v)
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return v
  // Dates saved at local midnight or with no time show as a date only.
  const midnight = d.getHours() === 0 && d.getMinutes() === 0
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(midnight ? {} : { hour: 'numeric', minute: '2-digit' }),
  }).format(d)
}

function text(v: unknown, empty = 'None'): string {
  if (v === null || v === undefined || v === '') return empty
  if (typeof v === 'object') {
    const o = v as Data
    return str(o.title) ?? str(o.name) ?? str(o.text) ?? empty
  }
  return String(v)
}

function clip(s: string, max = 280): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

/** Structured detail rows for an expanded activity entry. Works with old rows (from/to keys) and new rows (before/after keys). */
export function activityChanges(entry: Pick<ActivityEntry, 'type' | 'data'>, locale?: string): ActivityChange[] {
  const d = entry.data ?? {}
  const out: ActivityChange[] = []
  const card = named(d, 'card')
  const checklist = typeof d.checklist === 'string' ? d.checklist : named(d, 'checklist')
  const item = str(d.text) ?? ''
  const withCard = () => {
    if (card) out.push({ label: 'Card', value: card })
  }
  switch (entry.type) {
    case 'card_renamed': {
      const p = pair(d)
      out.push({ label: 'Title', before: text(p?.before, 'Untitled'), after: text(p?.after ?? card, 'Untitled') })
      break
    }
    case 'card_description': {
      const p = pair(d)
      if (p) out.push({ label: 'Description', before: clip(text(p.before, 'Empty')), after: clip(text(p.after, 'Empty')) })
      else out.push({ label: 'Description', value: 'Updated' })
      withCard()
      break
    }
    case 'card_due':
    case 'card_start': {
      const p = pair(d)
      const label = entry.type === 'card_due' ? 'Due date' : 'Start date'
      if (p) out.push({ label, before: dateText(p.before, locale), after: dateText(p.after, locale) })
      else out.push({ label, value: 'Changed' })
      withCard()
      break
    }
    case 'card_complete': {
      const done = !!d.complete
      out.push({ label: 'Status', before: done ? 'Incomplete' : 'Complete', after: done ? 'Complete' : 'Incomplete' })
      withCard()
      break
    }
    case 'card_moved': {
      out.push({ label: 'List', before: named(d, 'fromList') || 'Previous list', after: named(d, 'toList') || 'Another list' })
      withCard()
      break
    }
    case 'card_moved_in': {
      out.push({ label: 'Board', before: named(d, 'fromBoard') || 'Another board', after: 'This board' })
      if (named(d, 'toList')) out.push({ label: 'List', value: named(d, 'toList') })
      withCard()
      break
    }
    case 'card_moved_out': {
      out.push({ label: 'Board', before: 'This board', after: named(d, 'toBoard') || 'Another board' })
      if (named(d, 'fromList')) out.push({ label: 'List', value: named(d, 'fromList') })
      withCard()
      break
    }
    case 'card_created':
      withCard()
      if (named(d, 'list')) out.push({ label: 'List', value: named(d, 'list') })
      break
    case 'card_copied':
      withCard()
      if (named(d, 'from')) out.push({ label: 'Copied from', value: named(d, 'from') })
      if (named(d, 'list')) out.push({ label: 'List', value: named(d, 'list') })
      break
    case 'card_archived':
      out.push({ label: 'Card', before: card || 'Card', after: 'Archived' })
      break
    case 'card_restored':
      out.push({ label: 'Card', before: 'Archived', after: card || 'Restored' })
      if (named(d, 'toList')) out.push({ label: 'List', value: named(d, 'toList') })
      break
    case 'card_deleted':
      out.push({ label: 'Card', before: card || 'Card', after: 'Deleted' })
      break
    case 'card_cover': {
      if (d.removed) out.push({ label: 'Cover', value: 'Removed' })
      else if (typeof d.attachment === 'string') out.push({ label: 'Cover', value: 'Image: ' + d.attachment })
      else if (typeof d.color === 'string') out.push({ label: 'Cover color', value: d.color, color: d.color })
      else if (d.color === null) out.push({ label: 'Cover color', value: 'Cleared' })
      else if (typeof d.size === 'string') out.push({ label: 'Cover size', value: d.size })
      else out.push({ label: 'Cover', value: 'Changed' })
      withCard()
      break
    }
    case 'card_miro':
      out.push({ label: 'Miro link', value: typeof d.url === 'string' && d.url ? d.url : 'Removed' })
      withCard()
      break
    case 'card_member_added':
      out.push({ label: 'Member', value: 'Assigned ' + (named(d, 'member') || 'someone') })
      withCard()
      break
    case 'card_member_removed':
      out.push({ label: 'Member', value: 'Unassigned ' + (named(d, 'member') || 'someone') })
      withCard()
      break
    case 'card_label_added':
    case 'card_label_removed': {
      const label = obj(d, 'label')
      const name = (label && (str(label.name) || '')) || 'Unnamed label'
      const color = label ? str(label.color) : null
      out.push({ label: 'Label', value: (entry.type === 'card_label_added' ? 'Added ' : 'Removed ') + name, color })
      withCard()
      break
    }
    case 'card_linked':
    case 'card_unlinked':
      withCard()
      out.push({ label: entry.type === 'card_linked' ? 'Linked to' : 'Unlinked from', value: named(d, 'target') || 'a card' })
      break
    case 'comment_added':
    case 'comment_edited':
    case 'comment_deleted': {
      const p = pair(d)
      if (entry.type === 'comment_edited' && p) out.push({ label: 'Comment', before: clip(text(p.before, 'Empty')), after: clip(text(p.after, 'Empty')) })
      else if (typeof d.body === 'string' && d.body) out.push({ label: 'Comment', value: clip(d.body) })
      else out.push({ label: 'Comment', value: entry.type === 'comment_added' ? 'Added' : entry.type === 'comment_edited' ? 'Edited' : 'Removed' })
      withCard()
      break
    }
    case 'checklist_added':
      out.push({ label: 'Checklist', value: (d.restored ? 'Restored ' : 'Added ') + (checklist || 'checklist') })
      withCard()
      break
    case 'checklist_removed':
      out.push({ label: 'Checklist', value: 'Deleted ' + (checklist || 'checklist') })
      withCard()
      break
    case 'checklist_renamed': {
      const p = pair(d)
      out.push({ label: 'Checklist name', before: text(p?.before), after: text(p?.after) })
      withCard()
      break
    }
    case 'checkitem_added':
      out.push({ label: 'Checklist item', value: (d.restored ? 'Restored “' : 'Added “') + (item || 'item') + '”' })
      if (checklist) out.push({ label: 'Checklist', value: checklist })
      withCard()
      break
    case 'checkitem_removed':
      out.push({ label: 'Checklist item', value: 'Deleted “' + (item || 'item') + '”' })
      if (checklist) out.push({ label: 'Checklist', value: checklist })
      withCard()
      break
    case 'checkitem_checked':
      out.push({ label: 'Checklist item', before: 'Unchecked', after: 'Checked' })
      if (item) out.push({ label: 'Item', value: item })
      if (checklist) out.push({ label: 'Checklist', value: checklist })
      withCard()
      break
    case 'checkitem_unchecked':
      out.push({ label: 'Checklist item', before: 'Checked', after: 'Unchecked' })
      if (item) out.push({ label: 'Item', value: item })
      if (checklist) out.push({ label: 'Checklist', value: checklist })
      withCard()
      break
    case 'checkitem_assigned': {
      const p = pair(d)
      if (p) out.push({ label: 'Item owner', before: text(p.before, 'Nobody'), after: text(p.after, 'Nobody') })
      else out.push({ label: 'Item owner', value: 'Assigned' })
      if (item) out.push({ label: 'Item', value: item })
      withCard()
      break
    }
    case 'checkitem_start':
    case 'checkitem_due': {
      const label = entry.type === 'checkitem_start' ? 'Item start date' : 'Item due date'
      const p = has(d, 'before') || has(d, 'after') ? pair(d) : null
      if (p) out.push({ label, before: dateText(p.before, locale), after: dateText(p.after, locale) })
      else out.push({ label, value: dateText(entry.type === 'checkitem_start' ? d.startAt : d.dueAt, locale) })
      if (item) out.push({ label: 'Item', value: item })
      withCard()
      break
    }
    case 'attachment_added':
      out.push({ label: d.kind === 'link' ? 'Link attached' : 'Attachment added', value: str(d.name) || 'a file' })
      withCard()
      break
    case 'attachment_removed':
      out.push({ label: 'Attachment removed', value: str(d.name) || 'an attachment' })
      withCard()
      break
    case 'list_created':
      out.push({ label: 'List', value: 'Added ' + (named(d, 'list') || 'list') })
      break
    case 'list_renamed': {
      const p = pair(d)
      out.push({ label: 'List name', before: text(p?.before), after: text(p?.after ?? named(d, 'list')) })
      break
    }
    case 'list_moved': {
      const p = pair(d)
      const pos = (v: unknown) => (typeof v === 'number' ? 'Position ' + (v + 1) : text(v))
      if (p) out.push({ label: 'List order', before: pos(p.before), after: pos(p.after) })
      out.push({ label: 'List', value: named(d, 'list') })
      break
    }
    case 'list_archived':
    case 'list_restored':
    case 'list_deleted':
      out.push({
        label: 'List',
        before: entry.type === 'list_restored' ? 'Archived' : named(d, 'list') || 'List',
        after: entry.type === 'list_archived' ? 'Archived' : entry.type === 'list_deleted' ? 'Deleted' : named(d, 'list') || 'Restored',
      })
      if (entry.type === 'list_deleted' && typeof d.cards === 'number') out.push({ label: 'Cards deleted', value: String(d.cards) })
      break
    case 'list_cards_archived':
      out.push({ label: 'List', value: named(d, 'list') })
      if (d.count !== undefined) out.push({ label: 'Cards archived', value: String(d.count) })
      break
    case 'board_member_added':
      out.push({ label: 'Board member', value: 'Added ' + (named(d, 'member') || 'someone') + (typeof d.role === 'string' ? ' as ' + d.role : '') })
      break
    case 'board_member_removed':
      out.push({ label: 'Board member', value: 'Removed ' + (named(d, 'member') || 'someone') })
      break
    case 'board_member_role': {
      const p = has(d, 'before') || has(d, 'after') ? pair(d) : null
      if (p) out.push({ label: 'Role of ' + (named(d, 'member') || 'member'), before: text(p.before), after: text(p.after) })
      else out.push({ label: 'Role of ' + (named(d, 'member') || 'member'), value: text(d.role, 'member') })
      break
    }
    case 'board_theme': {
      const p = pair(d)
      out.push({ label: 'Theme', before: text(p?.before, 'Default'), after: text(p?.after, 'Default') })
      break
    }
    case 'board_background':
      if (d.cleared) out.push({ label: 'Background', value: 'Cleared' })
      else if (d.image) out.push({ label: 'Background', value: 'Image' + (typeof d.fit === 'string' ? ' (' + d.fit + ')' : '') })
      else if (typeof d.color === 'string') out.push({ label: 'Background color', value: d.color, color: d.color })
      else out.push({ label: 'Background', value: 'Changed' })
      break
    case 'board_updated': {
      for (const [key, value] of Object.entries(d)) {
        if (key === 'card') continue
        if (value && typeof value === 'object' && ('from' in (value as Data) || 'to' in (value as Data))) {
          const v = value as Data
          out.push({ label: key.charAt(0).toUpperCase() + key.slice(1), before: text(v.from), after: text(v.to) })
        } else if (typeof value === 'boolean') {
          out.push({ label: key.charAt(0).toUpperCase() + key.slice(1), value: key === 'description' ? 'Updated' : value ? 'Yes' : 'No' })
        } else if (typeof value !== 'object') {
          out.push({ label: key.charAt(0).toUpperCase() + key.slice(1), value: text(value) })
        }
      }
      if (!out.length) out.push({ label: 'Board settings', value: 'Updated' })
      break
    }
    case 'board_created':
    case 'board_archived':
    case 'board_restored':
      if (typeof d.title === 'string') out.push({ label: 'Board', value: d.title })
      break
    case 'board_copied':
      out.push({ label: 'Copied from', value: named(d, 'from') || 'a board' })
      if (typeof d.cards === 'number') out.push({ label: 'Cards', value: String(d.cards) })
      break
    case 'board_imported':
      if (typeof d.title === 'string') out.push({ label: 'Board', value: d.title })
      if (typeof d.lists === 'number') out.push({ label: 'Lists', value: String(d.lists) })
      if (typeof d.cards === 'number') out.push({ label: 'Cards', value: String(d.cards) })
      break
    case 'jira_linked':
    case 'jira_created':
    case 'jira_unlinked':
      out.push({ label: 'Jira issue', value: (str(d.key) || '') + (typeof d.summary === 'string' && d.summary ? ' · ' + d.summary : '') || 'Issue' })
      break
    case 'template_saved':
      out.push({ label: 'Template', value: str(d.title) || card || 'Saved' })
      break
    default: {
      const p = has(d, 'before') || has(d, 'after') ? pair(d) : null
      if (p) out.push({ label: 'Change', before: text(p.before), after: text(p.after) })
      withCard()
      break
    }
  }
  return out
}

/** One run of text in an expanded activity sentence. Bold runs are the highlighted values. */
export interface ActivityPart {
  text: string
  bold?: boolean
  /** Label color, drawn as a tiny round dot before the value. */
  color?: string | null
}

export type ActivitySentence = ActivityPart[]

const plain = (text: string): ActivityPart => ({ text })
const strong = (text: string, color?: string | null): ActivityPart => (color ? { text, bold: true, color } : { text, bold: true })

function isBlank(v: string | undefined): boolean {
  return v === undefined || v === '' || v === 'None' || v === 'Empty'
}

function lower(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1)
}

function unquote(s: string): string {
  return s.replace(/^“/, '').replace(/”$/, '')
}

/** Turns one structured change row into a plain-text sentence, e.g. "Changed list from To Do to WIP". */
function sentenceFor(change: ActivityChange, type: string): ActivitySentence {
  const label = change.label
  const field = lower(label)

  if (change.before !== undefined || change.after !== undefined) {
    const before = change.before
    const after = change.after
    // Status words read better as actions than as "changed X from A to B".
    if (label === 'Card' || label === 'List') {
      if (after === 'Archived') return [plain('Archived ' + field + ' '), strong(before ?? label)]
      if (after === 'Deleted') return [plain('Deleted ' + field + ' '), strong(before ?? label)]
      if (before === 'Archived') return [plain('Restored ' + field + ' '), strong(after ?? label)]
    }
    if (label === 'Status' && (after === 'Complete' || after === 'Incomplete')) {
      return [plain('Marked card as '), strong(after.toLowerCase())]
    }
    if (isBlank(before) && !isBlank(after)) return [plain('Set ' + field + ' to '), strong(after!, change.afterColor)]
    if (!isBlank(before) && isBlank(after)) return [plain('Cleared ' + field + ' (was '), strong(before!, change.beforeColor), plain(')')]
    if (isBlank(before) && isBlank(after)) return [plain('Cleared ' + field)]
    return [
      plain('Changed ' + field + ' from '),
      strong(before!, change.beforeColor),
      plain(' to '),
      strong(after!, change.afterColor),
    ]
  }

  const value = change.value ?? ''
  switch (label) {
    case 'Card':
      return [plain('On card '), strong(value)]
    case 'Checklist':
      if (/^(Added|Restored|Deleted) /.test(value)) {
        const [verb, ...rest] = value.split(' ')
        return [plain(verb + ' checklist '), strong(rest.join(' '))]
      }
      return [plain('In checklist '), strong(value)]
    case 'List':
      if (value.startsWith('Added ')) return [plain('Added list '), strong(value.slice(6))]
      return [plain('In list '), strong(value)]
    case 'Item':
      return [plain('On checklist item '), strong(value)]
    case 'Label': {
      const added = value.startsWith('Added ')
      const name = value.replace(/^(Added|Removed) /, '')
      return [plain(added ? 'Added label ' : 'Removed label '), strong(name, change.color)]
    }
    case 'Member':
      if (value.startsWith('Assigned ')) return [plain('Assigned '), strong(value.slice(9)), plain(' to the card')]
      if (value.startsWith('Unassigned ')) return [plain('Unassigned '), strong(value.slice(11)), plain(' from the card')]
      break
    case 'Checklist item': {
      const m = /^(Added|Restored|Deleted) (.*)$/.exec(value)
      if (m) return [plain(m[1] + ' checklist item '), strong(unquote(m[2]))]
      break
    }
    case 'Attachment added':
      return [plain('Added attachment '), strong(value)]
    case 'Link attached':
      return [plain('Added link '), strong(value)]
    case 'Attachment removed':
      return [plain('Removed attachment '), strong(value)]
    case 'Board member': {
      const m = /^(Added|Removed) (.*)$/.exec(value)
      if (m) return [plain(m[1] + ' board member '), strong(m[2])]
      break
    }
    case 'Cover color':
      if (value === 'Cleared') return [plain('Cleared cover color')]
      return [plain('Set cover color to '), strong(value, change.color)]
    case 'Cover':
      if (value === 'Removed') return [plain('Removed cover')]
      if (value.startsWith('Image: ')) return [plain('Set cover to image '), strong(value.slice(7))]
      break
    case 'Background':
      if (value === 'Cleared') return [plain('Cleared background')]
      break
    case 'Background color':
      return [plain('Set background color to '), strong(value, change.color)]
    case 'Description':
      if (value === 'Updated') return [plain('Updated description')]
      break
    case 'Comment':
      if (value === 'Added' || value === 'Edited' || value === 'Removed') return [plain(value + ' comment')]
      return [plain('Comment: '), strong('“' + value + '”')]
    case 'Board':
      return [plain(type === 'board_created' ? 'Created board ' : type === 'board_archived' ? 'Archived board ' : type === 'board_restored' ? 'Restored board ' : type === 'board_imported' ? 'Imported board ' : 'Board '), strong(value)]
  }
  if (value === 'Updated' || value === 'Changed') return [plain(value + ' ' + field)]
  if (label === 'Item owner' && value === 'Assigned') return [plain('Assigned an owner to the checklist item')]
  if (label === 'Miro' && (value === 'set' || value === 'cleared')) return [plain(value === 'set' ? 'Set the Miro link' : 'Cleared the Miro link')]
  if (label.startsWith('Role of ')) return [plain('Set ' + field + ' to '), strong(value)]
  if (label === 'Lists' || label === 'Cards' || label === 'Cards deleted' || label === 'Cards archived') return [plain(label + ': '), strong(value)]
  if (/date$/.test(field)) {
    if (value === 'None') return [plain('Cleared ' + field)]
    return [plain('Set ' + field + ' to '), strong(value)]
  }
  return [plain(label + ': '), strong(value, change.color)]
}

/** Plain-text bulleted sentences for an expanded activity entry (audit-log style, no boxes). */
export function activitySentences(entry: Pick<ActivityEntry, 'type' | 'data'>, locale?: string): ActivitySentence[] {
  const d = entry.data ?? {}
  const item = str(d.text) ?? ''
  const changes = activityChanges(entry, locale)
  const out: ActivitySentence[] = []

  if (entry.type === 'checkitem_checked' || entry.type === 'checkitem_unchecked') {
    const state = entry.type === 'checkitem_checked' ? 'checked' : 'unchecked'
    out.push(item
      ? [plain('Marked checklist item '), strong(item), plain(' as '), strong(state)]
      : [plain('Marked checklist item as '), strong(state)])
    for (const c of changes) {
      if (c.label === 'Checklist item' || c.label === 'Item') continue
      out.push(sentenceFor(c, entry.type))
    }
    return out
  }

  for (const c of changes) out.push(sentenceFor(c, entry.type))
  return out
}

/** Flattens a sentence to plain text, for tests and accessible labels. */
export function sentenceText(sentence: ActivitySentence): string {
  return sentence.map((p) => p.text).join('')
}
