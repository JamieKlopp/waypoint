import { useId, useState, type ReactNode } from 'react'
import type { ActivityEntry, Member } from '../shared/types'
import { activityFullStamp, activityLook, activitySentences, activityStamp, type ActivityIcon } from '../shared/activityView'
import { describeActivity } from './format'
import { labelHex } from '../shared/palette'
import { AgentBadge, Avatar, memberById } from './ui'

const PATHS: Record<ActivityIcon, ReactNode> = {
  move: <><path d="M4 12h16" /><path d="m14 6 6 6-6 6" /><path d="m10 6-6 6 6 6" opacity=".45" /></>,
  label: <><path d="M3 12V4h8l10 10-8 8L3 12z" /><circle cx="7.5" cy="8.5" r="1.4" /></>,
  check: <><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="m8 12 3 3 5-6" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  attach: <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.6 1.6 0 0 1-2.3-2.3L15 7.3" />,
  edit: <><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" /><path d="m14.5 7.5 3 3" /></>,
  comment: <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-5 4v-4h-.5" />,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  trash: <><path d="M4 7h16" /><path d="M9 7V4.5h6V7" /><path d="M6.5 7 7.5 20h9l1-13" /></>,
  user: <><circle cx="12" cy="8" r="3.8" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>,
  archive: <><rect x="3.5" y="4" width="17" height="4.5" rx="1" /><path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5" /><path d="M10 12.5h4" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  board: <><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M9 4v16M15 4v10" /></>,
}

export function ActivityIconBadge({ type, data }: { type: string; data: Record<string, unknown> }) {
  const look = activityLook(type, data)
  return (
    <span className={`act-badge tone-${look.tone}`} data-icon={look.icon} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {PATHS[look.icon]}
      </svg>
    </span>
  )
}

function Swatch({ color }: { color?: string | null }) {
  if (!color) return null
  return <span className="act-swatch" style={{ background: color.startsWith('#') ? color : labelHex(color) }} aria-hidden="true" />
}

export function ActivityFeed({
  entries,
  members,
  nameOf,
  compact = false,
  emptyText = 'No activity yet.',
}: {
  entries: ActivityEntry[]
  members: Member[]
  nameOf: (id: string | null) => string
  compact?: boolean
  emptyText?: string
}) {
  // Accordion: at most one activity row is expanded at a time.
  const [openId, setOpenId] = useState<number | null>(null)
  const baseId = useId()
  const now = new Date()
  if (entries.length === 0) return <p className="muted">{emptyText}</p>
  return (
    <ul className={`act-feed${compact ? ' compact' : ''}`}>
      {entries.map((entry) => {
        const expanded = openId === entry.id
        const person = entry.memberId ? memberById(members, entry.memberId) : undefined
        const who = entry.actorName || person?.displayName || nameOf(entry.memberId) || 'Someone'
        const detailId = `${baseId}-${entry.id}`
        const sentences = expanded ? activitySentences(entry) : []
        const summary = describeActivity(entry, nameOf)
        return (
          <li key={entry.id} className={`act-item${expanded ? ' open' : ''}`} data-activity-id={entry.id} data-activity-type={entry.type}>
            <button
              type="button"
              className="act-row"
              aria-expanded={expanded}
              aria-controls={detailId}
              onClick={() => setOpenId((prev) => (prev === entry.id ? null : entry.id))}
            >
              <span className="act-avatars">
                {person ? (
                  <Avatar person={person} size={compact ? 26 : 32} />
                ) : (
                  <span className="avatar act-avatar-fallback" style={{ width: compact ? 26 : 32, height: compact ? 26 : 32 }} aria-hidden="true">
                    {who.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <ActivityIconBadge type={entry.type} data={entry.data} />
              </span>
              <span className="act-summary">{person?.memberType === 'agent' && <AgentBadge />}{summary}</span>
              <time className="act-stamp" dateTime={entry.createdAt} title={activityFullStamp(entry.createdAt)}>
                {activityStamp(entry.createdAt, now)}
              </time>
              <span className="act-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </span>
            </button>
            <div className="act-detail-wrap" id={detailId} aria-hidden={!expanded}>
              <div className="act-detail-clip">
                {expanded && (
                  <div className="act-detail">
                    {sentences.length > 0 && (
                      <ul className="act-lines">
                        {sentences.map((sentence, i) => (
                          <li key={i} className="act-line">
                            <span className="act-line-text">
                              {sentence.map((part, j) =>
                                part.bold ? (
                                  <strong key={j} className="act-val">
                                    {part.color ? <Swatch color={part.color} /> : null}
                                    {part.text}
                                  </strong>
                                ) : (
                                  <span key={j}>{part.text}</span>
                                ),
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="act-meta-line">
                      <time className="act-full-stamp" dateTime={entry.createdAt}>
                        {activityFullStamp(entry.createdAt)}
                      </time>
                      {' · '}
                      <span className="act-who">
                        {who}
                        {person?.username ? <span className="act-tag"> (@{person.username})</span> : null}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
