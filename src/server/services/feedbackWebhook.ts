import { envGet } from '../config'
// Pushes a notice to the feedback routine webhook whenever a user submits feedback,
// so the reviewing bot wakes within seconds instead of waiting for its next poll.
// The call is fire-and-forget: a slow or unreachable webhook never delays or fails
// the user's submission. The secret is only ever read from the environment and is
// never logged.

export const FEEDBACK_WEBHOOK_TIMEOUT_MS = 5000

export interface FeedbackWebhookPayload {
  event: 'feedback.created'
  id: string
  category: string
  title: string
  message: string
  boardId: string | null
  submitterName: string
  submitterEmail: string | null
  createdAt: string
}

function webhookSecret(env: NodeJS.ProcessEnv): string | null {
  const secret = envGet(env, 'FEEDBACK_WEBHOOK_SECRET')
  return secret && secret.trim() ? secret : null
}

/**
 * Returns the webhook URL to call, or null when the push is disabled:
 * WAYPOINT_FEEDBACK_WEBHOOK_DISABLED=1, no URL configured, or no secret configured.
 * There is no default URL: the push is off unless WAYPOINT_FEEDBACK_WEBHOOK_URL is set.
 */
export function resolveFeedbackWebhookUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (envGet(env, 'FEEDBACK_WEBHOOK_DISABLED') === '1') return null
  if (!webhookSecret(env)) return null
  const configured = envGet(env, 'FEEDBACK_WEBHOOK_URL')
  if (configured !== undefined) {
    const trimmed = configured.trim()
    return trimmed ? trimmed : null
  }
  return null
}

/** Sends the webhook POST. Never throws; failures are logged without headers or secrets. */
export async function notifyFeedbackWebhook(
  payload: FeedbackWebhookPayload,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    const url = resolveFeedbackWebhookUrl(env)
    const secret = webhookSecret(env)
    if (!url || !secret) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FEEDBACK_WEBHOOK_TIMEOUT_MS)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + secret,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      // Drain the body so the connection can be released.
      try {
        await res.arrayBuffer()
      } catch {
        /* ignore */
      }
      if (!res.ok) console.error('[feedback-webhook] delivery failed for ' + payload.id + ': HTTP ' + res.status)
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } } | undefined
    const reason =
      e?.name === 'AbortError'
        ? 'timed out after ' + FEEDBACK_WEBHOOK_TIMEOUT_MS + ' ms'
        : e?.cause?.code || e?.cause?.message || e?.message || 'network error'
    console.error('[feedback-webhook] delivery failed for ' + payload.id + ': ' + reason)
  }
}
