import { getBranding } from '../shared/branding'
const appName = () => getBranding().appName
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Invite, Member, PublicInviteInfo, Role } from '../shared/types'
import { api } from './api'
import { shareOrigin } from './serverUrl'
import { ago } from './format'
import { go } from './route'
import { useStore } from './store'
import { Avatar, Dialog, messageOf } from './ui'
import { WaypointLogotype } from './logotype'

const LAST_USER_KEY = 'waypoint.lastUser'
function saveLastUser(username: string | null | undefined) {
  try {
    if (username) localStorage.setItem(LAST_USER_KEY, username)
  } catch {
    /* private mode */
  }
}

export function InviteAcceptPage({ token }: { token: string }) {
  const loadSession = useStore((s) => s.loadSession)
  const [info, setInfo] = useState<PublicInviteInfo | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    void api<PublicInviteInfo>(`api/invites/${encodeURIComponent(token)}`)
      .then((data) => {
        if (!active) return
        setInfo(data)
        setName(data.suggestedName || '')
        setLoading(false)
      })
      .catch((err) => {
        if (!active) return
        setLoadError(messageOf(err))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [token])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!name.trim()) {
      setError('Enter your name')
      return
    }
    if (password.length < 10) {
      setError('Password must be at least 10 characters')
      return
    }
    if (password !== confirm) {
      setError('Passwords do not match')
      return
    }
    setBusy(true)
    try {
      const res = await api<{ ok: boolean; me: Member }>(`api/invites/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), password }),
      })
      saveLastUser(res?.me?.username)
      go('')
      await loadSession()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="gate">
      <WaypointLogotype variant="stacked" tone="light" className="gate-logotype" />
      {loading ? (
        <div className="gate-card">
          <h1>Checking your invitation…</h1>
          <p>One moment while we verify your link.</p>
        </div>
      ) : loadError || !info ? (
        <div className="gate-card">
          <h1>Invitation not available</h1>
          <p>{loadError || 'This invitation link is not valid.'}</p>
          <button
            type="button"
            className="primary"
            onClick={() => {
              go('')
              void loadSession()
            }}
          >
            Go to sign in
          </button>
        </div>
      ) : (
        <form className="gate-card" onSubmit={submit}>
          <h1>You’re invited to {appName()}</h1>
          <p>
            {info.invitedByName ? `${info.invitedByName} invited you to join ${appName()}.` : `Set up your account to join ${appName()}.`}
            {info.role === 'admin' ? ' You will join as a workspace admin.' : ''}
          </p>
          <label className="field">
            <span className="field-label">Email</span>
            <input type="email" value={info.email} readOnly className="input-readonly" />
          </label>
          <label className="field">
            <span className="field-label">Your name</span>
            <input
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              autoFocus
              required
            />
          </label>
          <label className="field">
            <span className="field-label">Create password</span>
            <input
              type="password"
              name="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              minLength={10}
              placeholder="At least 10 characters"
              required
            />
          </label>
          <label className="field">
            <span className="field-label">Confirm password</span>
            <input
              type="password"
              name="confirm-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              autoComplete="new-password"
              minLength={10}
              required
            />
          </label>
          {error && <p className="banner bad">{error}</p>}
          <button className="primary" type="submit" disabled={busy || !name.trim() || !password || !confirm}>
            {busy ? 'Joining…' : 'Join ' + appName()}
          </button>
        </form>
      )}
    </div>
  )
}

export function ChangePasswordDialog({
  hasPassword,
  onClose,
  onSaved,
}: {
  hasPassword: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters')
      return
    }
    if (newPassword !== confirm) {
      setError('New passwords do not match')
      return
    }
    setBusy(true)
    try {
      await api('api/account/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={hasPassword ? 'Change password' : 'Set a personal password'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted" style={{ margin: 0 }}>
          {hasPassword
            ? 'Update the personal password you use to sign in to ' + appName() + '.'
            : 'Once you set a personal password, your account will sign in with only your personal password instead of the shared site password.'}
        </p>
        <label className="field">
          <span className="field-label">{hasPassword ? 'Current password' : 'Current site password'}</span>
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
            required
          />
        </label>
        <label className="field">
          <span className="field-label">New password</span>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            autoComplete="new-password"
            minLength={10}
            placeholder="At least 10 characters"
            required
          />
        </label>
        <label className="field">
          <span className="field-label">Confirm new password</span>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            minLength={10}
            required
          />
        </label>
        {error && <p className="banner bad">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !currentPassword || !newPassword || !confirm}>
            {busy ? 'Saving…' : 'Save password'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function PeopleInvitesDialog({ onClose }: { onClose: () => void }) {
  const me = useStore((s) => s.session?.me)
  const loadSession = useStore((s) => s.loadSession)
  const [invites, setInvites] = useState<Invite[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [busy, setBusy] = useState(false)
  const [createdUrl, setCreatedUrl] = useState('')
  const [createdEmail, setCreatedEmail] = useState('')
  const [copied, setCopied] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const data = await api<{ invites: Invite[]; members: Member[] }>('api/admin/invites')
      setInvites(data.invites)
      setMembers(data.members)
      setError('')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!email.trim()) return
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      const res = await api<{ invite: Invite; url: string; path: string }>('api/admin/invites', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), role }),
      })
      const fullUrl = res.url || new URL(res.path, shareOrigin() || location.origin).toString()
      setCreatedUrl(fullUrl)
      setCreatedEmail(res.invite.email)
      setEmail('')
      await refresh()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function copyLink() {
    if (!createdUrl) return
    try {
      await navigator.clipboard.writeText(createdUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      /* fallback: user can copy from input */
    }
  }

  async function revoke(id: string) {
    setError('')
    try {
      await api(`api/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE' })
      await refresh()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  async function patchMember(id: string, patch: { role?: Role; active?: boolean }) {
    setError('')
    try {
      await api(`api/admin/members/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      await Promise.all([refresh(), loadSession()])
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const pendingInvites = invites.filter((i) => i.status === 'pending')
  const pastInvites = invites.filter((i) => i.status !== 'pending').slice(0, 8)

  return (
    <Dialog title="People & Invites" wide onClose={onClose}>
      <div className="stack">
        <form className="invite-form" onSubmit={create}>
          <label className="field" style={{ flex: 1 }}>
            <span className="field-label">Invite by email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              required
            />
          </label>
          <label className="field" style={{ width: 140 }}>
            <span className="field-label">Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
              <option value="observer">Observer</option>
            </select>
          </label>
          <button type="submit" className="primary" disabled={busy || !email.trim()} style={{ alignSelf: 'end' }}>
            {busy ? 'Creating…' : 'Create invite link'}
          </button>
        </form>

        {createdUrl && (
          <div className="invite-created">
            <div className="split">
              <strong>One-time invite link for {createdEmail}</strong>
              <span className="muted">Expires in 7 days</span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input type="text" value={createdUrl} readOnly className="input-readonly" style={{ flex: 1 }} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="primary" onClick={() => void copyLink()}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
          </div>
        )}

        {error && <p className="banner bad">{error}</p>}
        {loading && <p className="muted">Loading…</p>}

        {!loading && (
          <>
            <div className="stack" style={{ gap: 6 }}>
              <strong>Pending invites ({pendingInvites.length})</strong>
              {pendingInvites.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No pending invites.</p>
              ) : (
                <div className="invite-list">
                  {pendingInvites.map((inv) => (
                    <div key={inv.id} className="invite-row">
                      <div>
                        <strong>{inv.email}</strong>
                        <div className="muted">
                          {inv.role} · expires {new Date(inv.expiresAt).toLocaleDateString()}
                        </div>
                      </div>
                      <button type="button" className="danger-btn" onClick={() => void revoke(inv.id)}>
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {pastInvites.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <strong className="muted">Recent invites</strong>
                <div className="invite-list">
                  {pastInvites.map((inv) => (
                    <div key={inv.id} className="invite-row">
                      <div>
                        <span>{inv.email}</span>
                        <div className="muted">
                          {inv.role} · {inv.status} {inv.acceptedAt ? ago(inv.acceptedAt) : inv.revokedAt ? ago(inv.revokedAt) : ''}
                        </div>
                      </div>
                      <span className={'adm-badge status-' + (inv.status === 'accepted' ? 'active' : 'suspended')}>
                        {inv.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="stack" style={{ gap: 6 }}>
              <strong>Workspace people ({members.length})</strong>
              <div className="invite-list">
                {members.map((m) => {
                  const isSelf = me?.id === m.id
                  const active = !m.deactivated && m.status !== 'suspended'
                  return (
                    <div key={m.id} className="invite-row">
                      <div className="row" style={{ gap: 10 }}>
                        <Avatar person={m} />
                        <div>
                          <strong>
                            {m.displayName} {isSelf && <span className="muted">(you)</span>}
                          </strong>
                          <div className="muted">
                            @{m.username}
                            {m.email ? ` · ${m.email}` : ''} · {m.hasPassword ? 'Personal password' : 'Site password'}
                          </div>
                        </div>
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <select
                          aria-label={`Role for ${m.displayName}`}
                          value={m.role}
                          onChange={(e) => void patchMember(m.id, { role: e.target.value as Role })}
                        >
                          <option value="admin">Admin</option>
                          <option value="member">Member</option>
                          <option value="observer">Observer</option>
                        </select>
                        <button
                          type="button"
                          disabled={isSelf && active}
                          onClick={() => void patchMember(m.id, { active: !active })}
                        >
                          {active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
