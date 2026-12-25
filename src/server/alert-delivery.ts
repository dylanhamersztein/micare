// Delivers the operator's alerts, the daily stale-verification digest and the
// weekly sweep's held revocations, two ways (ADR-0007): always a structured
// log line (durable audit trail in Vercel logs) and, when ALERT_MOCK is false,
// an email to OPERATOR_ALERT_EMAIL via the Resend REST API. Resend is called
// over fetch — no new npm dependency, matching the "no new external
// dependency" decision. ALERT_MOCK (default true) keeps the suite and local
// runs offline.

import { env } from '../env.server'
import { formatStaleAlertText } from '../stale-alert'
import type { StalePractitioner } from '../stale-alert'
import { sendResendEmail } from './resend'

export type AlertChannel = 'log' | 'email'

export async function deliverStaleAlert(
  stale: ReadonlyArray<StalePractitioner>,
): Promise<{ channel: AlertChannel }> {
  const body = formatStaleAlertText(stale, env.STALE_VERIFICATION_DAYS)

  // Always emit the structured log line — this is the queryable audit trail.
  console.log(
    '[cron:stale-alert]',
    JSON.stringify({ staleCount: stale.length, body }),
  )

  // Nothing to email, or email is mocked off: the log line is the delivery.
  if (env.ALERT_MOCK || stale.length === 0) {
    return { channel: 'log' }
  }

  await sendResendEmail({
    from: 'MiCare Alerts <alerts@micare.co.uk>',
    to: env.OPERATOR_ALERT_EMAIL!,
    subject: `MiCare: ${stale.length} stale practitioner verification(s)`,
    text: body,
  })
  return { channel: 'email' }
}

// The weekly sweep could not find these Practitioners on the register, and could
// not trust that answer enough to revoke them (ADR-0031).
export async function deliverHeldRevocationsAlert(
  held: ReadonlyArray<{
    short_id: string
    full_name: string
    goc_number: string
  }>,
  stillVerified: number,
): Promise<void> {
  const body = [
    `The weekly check confirmed ${stillVerified} practitioner(s) and could not find ${held.length} on the GOC register:`,
    ...held.map((p) => `- ${p.short_id} ${p.full_name} (GOC ${p.goc_number})`),
    '',
    "None of them was revoked or refunded, because an answer like this can mean the register's search has changed.",
    "Look each of them up at https://str.optical.org. If any of them is listed, MiCare's search needs fixing. If all of them have left, ADR-0031 says how to revoke them.",
  ].join('\n')

  console.log(
    '[cron:re-verify] revocations held',
    JSON.stringify({ heldCount: held.length, body }),
  )
  if (env.ALERT_MOCK) return

  await sendResendEmail({
    from: 'MiCare Alerts <alerts@micare.co.uk>',
    to: env.OPERATOR_ALERT_EMAIL!,
    subject: `MiCare: ${held.length} revocation(s) held for you to check`,
    text: body,
  })
}
