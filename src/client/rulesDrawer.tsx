import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { BoardRule, RuleActionConfig, RuleActionType, RuleCondition, RuleTriggerType } from '../shared/types'
import { api } from './api'
import { messageOf } from './ui'

interface DraftRule {
  name: string
  promptText: string
  triggerType: RuleTriggerType
  condition: RuleCondition
  actionType: RuleActionType
  action: RuleActionConfig
}

const TRIGGER_LABELS: Record<RuleTriggerType, string> = {
  card_created: 'When a card is created',
  card_moved: 'When a card moves',
  due_date_set: 'When a due date is set',
  dependency_unblocked: 'When dependencies unblock',
}

const ACTION_LABELS: Record<RuleActionType, string> = {
  move_to_list: 'Move to list',
  add_label: 'Add label',
  assign_member: 'Assign member',
  set_due_complete: 'Set due complete',
  set_custom_field: 'Set custom field',
  notify_webhook: 'Notify webhook',
}

function summarizeRule(r: Pick<BoardRule, 'triggerType' | 'condition' | 'actionType' | 'action'>): string {
  const condParts: string[] = []
  if (r.condition.listName) condParts.push(`list = "${r.condition.listName}"`)
  if (r.condition.labelName) condParts.push(`label = "${r.condition.labelName}"`)
  if (r.condition.hasDueDate) condParts.push('has due date')

  const actParts: string[] = [ACTION_LABELS[r.actionType] ?? r.actionType]
  if (r.action.listName) actParts.push(`"${r.action.listName}"`)
  if (r.action.labelName) actParts.push(`"${r.action.labelName}"`)
  if (r.action.memberName) actParts.push(`@${r.action.memberName}`)
  if (r.actionType === 'set_due_complete') actParts.push(r.action.dueComplete === false ? 'incomplete' : 'complete')
  if (r.action.fieldName) actParts.push(`${r.action.fieldName} = ${String(r.action.fieldValue ?? '')}`)
  if (r.action.webhookUrl) actParts.push(r.action.webhookUrl)

  return `${TRIGGER_LABELS[r.triggerType] ?? r.triggerType}${condParts.length ? ` (${condParts.join(', ')})` : ''} → ${actParts.join(' ')}`
}

export function RulesDrawer({
  boardId,
  canEdit,
  onClose,
}: {
  boardId: string
  canEdit: boolean
  onClose: () => void
}) {
  const [rules, setRules] = useState<BoardRule[]>([])
  const [loading, setLoading] = useState(true)
  const [prompt, setPrompt] = useState('')
  const [draft, setDraft] = useState<{ rule: DraftRule; source: 'ai' | 'heuristic' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<{ rules: BoardRule[] }>(`api/boards/${encodeURIComponent(boardId)}/rules`)
      setRules(res.rules ?? [])
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoading(false)
    }
  }, [boardId])

  useEffect(() => {
    void load()
  }, [load])

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault()
    if (!prompt.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await api<{ rule: DraftRule; source: 'ai' | 'heuristic' }>(
        `api/boards/${encodeURIComponent(boardId)}/rules/generate`,
        { method: 'POST', body: JSON.stringify({ prompt: prompt.trim() }) },
      )
      setDraft(res)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveDraft = async () => {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      await api(`api/boards/${encodeURIComponent(boardId)}/rules`, {
        method: 'POST',
        body: JSON.stringify(draft.rule),
      })
      setDraft(null)
      setPrompt('')
      await load()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (rule: BoardRule) => {
    try {
      await api(`api/rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled }),
      })
      await load()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const handleDelete = async (rule: BoardRule) => {
    try {
      await api(`api/rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' })
      await load()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="dialog rules-dialog" role="dialog" aria-label="Board Automations" onMouseDown={(e) => e.stopPropagation()}>
        <header className="dialog-head">
          <h2>Automations (Prompt-to-Rule)</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </header>
        <div className="dialog-body">
          <p className="muted">
            Describe a board rule in plain English. Rules run locally with zero token cost and strict loop protection.
          </p>

          {canEdit && (
            <form onSubmit={(e) => void handleGenerate(e)} className="rules-form">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder='e.g. "When a card moves to Done, mark due complete" or "When a card is created, add label Triage"'
                disabled={busy}
              />
              <div className="rules-form-actions">
                <button type="submit" className="primary" disabled={!prompt.trim() || busy}>
                  {busy ? 'Generating…' : 'Preview Rule'}
                </button>
              </div>
            </form>
          )}

          {error && <p className="banner bad">{error}</p>}

          {draft && (
            <div className="rule-preview-box">
              <div className="rule-preview-head">
                <strong>Generated Rule Preview</strong>
                <span className="pill">{draft.source === 'ai' ? 'BYOAI' : 'Local parser'}</span>
              </div>
              <p className="rule-summary">{summarizeRule(draft.rule)}</p>
              <div className="rules-form-actions">
                <button type="button" className="ghost" onClick={() => setDraft(null)} disabled={busy}>
                  Discard
                </button>
                <button type="button" className="primary" onClick={() => void handleSaveDraft()} disabled={busy}>
                  Save &amp; Enable Rule
                </button>
              </div>
            </div>
          )}

          <div className="rules-list-wrap">
            <h3>Active &amp; Saved Rules ({rules.length})</h3>
            {loading && <p className="muted">Loading rules…</p>}
            {!loading && rules.length === 0 && <p className="muted">No automation rules on this board yet.</p>}
            <ul className="rules-list">
              {rules.map((rule) => (
                <li key={rule.id} className={rule.enabled ? 'rule-row' : 'rule-row disabled'}>
                  <div className="rule-row-main">
                    <strong>{rule.name}</strong>
                    <div className="muted rule-summary">{summarizeRule(rule)}</div>
                    <div className="muted rule-meta">
                      Runs: {rule.runCount}
                      {rule.lastRunAt ? ` · Last run: ${new Date(rule.lastRunAt).toLocaleString()}` : ''}
                    </div>
                  </div>
                  {canEdit && (
                    <div className="rule-row-actions">
                      <label className="check">
                        <input type="checkbox" checked={rule.enabled} onChange={() => void handleToggle(rule)} />
                        On
                      </label>
                      <button type="button" className="ghost" onClick={() => void handleDelete(rule)} aria-label="Delete rule">
                        Delete
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  )
}
