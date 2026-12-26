import type { ActivityEntry } from '../shared/types'
import { dueState, type DueState } from '../shared/due'

export function dueOf(dueAt: string | null, complete: boolean, soonHours = 24): DueState {
  return dueState(dueAt, complete, Date.now(), soonHours * 3_600_000)
}

export function formatWhen(iso: string | null, withTime = true): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  }).format(date)
}

export function ago(iso: string): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const minutes = Math.round((Date.now() - then) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.round(hours / 24)
  if (days < 14) return `${days} day${days === 1 ? '' : 's'} ago`
  return formatWhen(iso, false)
}

export function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString()
}

function titled(data: Record<string, unknown>, key: string): string {
  const value = data[key]
  if (value && typeof value === 'object' && 'title' in value && typeof (value as { title: unknown }).title === 'string') {
    return (value as { title: string }).title
  }
  if (value && typeof value === 'object' && 'name' in value && typeof (value as { name: unknown }).name === 'string') {
    return (value as { name: string }).name
  }
  return ''
}

export function describeActivity(entry: ActivityEntry, nameOf: (id: string | null) => string): string {
  const who = entry.actorName || nameOf(entry.memberId) || 'Someone'
  const data = entry.data
  const card = titled(data, 'card')
  const quote = card ? `“${card}”` : 'a card'
  switch (entry.type) {
    case 'board_created':
      return `${who} created this board`
    case 'board_updated':
      return `${who} updated the board settings`
    case 'board_archived':
      return `${who} archived this board`
    case 'board_restored':
      return `${who} restored this board`
    case 'board_copied':
      return `${who} copied “${titled(data, 'from') || 'a board'}”`
    case 'board_imported':
      return `${who} imported this board`
    case 'board_member_added':
      return `${who} added ${titled(data, 'member') || 'someone'} to the board`
    case 'board_member_removed':
      return `${who} removed ${titled(data, 'member') || 'someone'} from the board`
    case 'board_member_role':
      return `${who} changed ${titled(data, 'member') || 'someone'} to ${String(data.role || 'member')}`
    case 'list_created':
      return `${who} added the list “${titled(data, 'list')}”`
    case 'list_renamed':
      return `${who} renamed a list to “${titled(data, 'list')}”`
    case 'list_moved':
      return `${who} reordered “${titled(data, 'list')}”`
    case 'list_archived':
      return `${who} archived the list “${titled(data, 'list')}”`
    case 'list_deleted':
      return who + ' permanently deleted the list “' + titled(data, 'list') + '”'
    case 'list_restored':
      return `${who} restored the list “${titled(data, 'list')}”`
    case 'list_cards_archived':
      return `${who} archived ${String(data.count || 'the')} cards in “${titled(data, 'list')}”`
    case 'card_created':
      return `${who} added ${quote}`
    case 'card_renamed':
      return `${who} renamed a card to “${String(data.to || card)}”`
    case 'card_moved':
      return `${who} moved ${quote} to ${titled(data, 'toList') || 'another list'}`
    case 'card_moved_in':
      return `${who} brought ${quote} in from ${titled(data, 'fromBoard') || 'another board'}`
    case 'card_moved_out':
      return `${who} moved ${quote} to ${titled(data, 'toBoard') || 'another board'}`
    case 'card_copied':
      return `${who} copied ${quote}`
    case 'card_archived':
      return `${who} archived ${quote}`
    case 'card_restored':
      return `${who} restored ${quote}`
    case 'card_deleted':
      return `${who} deleted ${quote}`
    case 'card_due':
      return data.to ? `${who} set a due date on ${quote}` : `${who} cleared the due date on ${quote}`
    case 'card_complete':
      return data.complete ? `${who} marked ${quote} complete` : `${who} marked ${quote} incomplete`
    case 'card_start':
      return `${who} changed the start date on ${quote}`
    case 'card_description':
      return `${who} edited the description of ${quote}`
    case 'card_cover':
      return data.removed ? `${who} removed the cover on ${quote}` : `${who} set the cover on ${quote}`
    case 'card_miro':
      return `${who} updated the Miro link on ${quote}`
    case 'card_member_added':
      return `${who} assigned ${titled(data, 'member') || 'someone'} to ${quote}`
    case 'card_member_removed':
      return `${who} unassigned ${titled(data, 'member') || 'someone'} from ${quote}`
    case 'comment_added':
      return `${who} commented on ${quote}`
    case 'comment_edited':
      return `${who} edited a comment on ${quote}`
    case 'comment_deleted':
      return `${who} removed a comment on ${quote}`
    case 'checklist_added':
      return `${who} added a checklist to ${quote}`
    case 'checklist_renamed':
      return `${who} renamed a checklist on ${quote}`
    case 'checklist_removed':
      return `${who} removed a checklist from ${quote}`
    case 'checkitem_added':
      return `${who} added “${String(data.text || 'an item')}”`
    case 'checkitem_checked':
      return `${who} checked “${String(data.text || 'an item')}”`
    case 'checkitem_unchecked':
      return `${who} unchecked “${String(data.text || 'an item')}”`
    case 'checkitem_removed':
      return `${who} removed “${String(data.text || 'an item')}”`
    case 'attachment_added':
      return `${who} attached ${String(data.name || 'a file')}`
    case 'attachment_removed':
      return `${who} removed ${String(data.name || 'an attachment')}`
    case 'card_label_added':
      return `${who} added the label “${titled(data, 'label') || 'label'}” to ${quote}`
    case 'card_label_removed':
      return `${who} removed the label “${titled(data, 'label') || 'label'}” from ${quote}`
    case 'checkitem_assigned':
      return `${who} assigned “${String(data.text || 'an item')}”`
    case 'checkitem_start':
    case 'checkitem_due':
      return `${who} changed a checklist item date on ${quote}`
    case 'board_theme':
      return `${who} changed the board theme`
    case 'board_background':
      return `${who} changed the board background`
    case 'card_linked':
      return `${who} linked ${quote} to ${titled(data, 'target') || 'another card'}`
    case 'card_unlinked':
      return `${who} unlinked ${quote} from ${titled(data, 'target') || 'another card'}`
    case 'jira_linked':
    case 'jira_created':
      return `${who} linked Jira issue ${String(data.key || '')}`.trim()
    case 'jira_unlinked':
      return `${who} unlinked Jira issue ${String(data.key || '')}`.trim()
    case 'template_saved':
      return `${who} saved ${quote} as a template`
    default:
      return `${who} updated the board`
  }
}
