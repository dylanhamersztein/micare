// Weekly re-verification cron (ADR-0007 / issue #13). Iterates every visible
// Practitioner, re-runs the verification deep module, and applies the row
// transition itself. verify() owns the verifications-table write; this module
// only updates the practitioners row.
//
// "Visible" is the isVisible() predicate applied to live row state, never a
// stored flag (ADR-0024) — the sweep and the consumer surfaces therefore
// cover exactly the same Practitioners.
//
//   found-active -> still active: bump last_verified_at.
//   not-found    -> struck off:   verification_status = 'revoked', which is
//                                  itself what hides them, and the refund.
//                                  This happens after the checks. Somebody the
//                                  search returned nobody for is revoked only
//                                  if the run shows the search works: a search
//                                  field the register no longer knows gets the
//                                  same "0 Results" (issue #95, ADR-0031).
//                                  Otherwise they are held and the operator is
//                                  emailed. A suspended or student entry was
//                                  found, so it is never held.
//   error/ambiguous -> transient: leave the row alone. The un-bumped
//                                  last_verified_at ages it into the daily
//                                  stale alert; we never hide a legitimate
//                                  practitioner over a scraper hiccup.

import { env } from '../env.server'
import type { ProfessionCode } from '../verification'
import type { SubscriptionStatus, VerificationStatus } from '../visibility'
import { hasMinFields, isVisible } from '../visibility'
import { deliverHeldRevocationsAlert } from './alert-delivery'
import { cronAuthError } from './cron-auth'
import { db } from './db'
import { handleRevocationRefund } from './revocation-refund-impl'
import { verify } from './verification-impl'

// shortcut: a fixed limit with no override, so if more than this many really do
// leave at once every run holds them. Raise it, or add an operator route, then.
const MAX_MISSING_PER_RUN = 3

// shortcut: one request checks everybody, so it stops here to leave time to act
// inside Vercel's 300s default. Split it into batches when `unchecked` is not 0
// (issue #98).
const CHECK_BUDGET_MS = 240_000

export type ReVerificationSummary = {
  checked: number
  unchecked: number
  stillVerified: number
  revoked: number
  held: number
  indeterminate: number
}

type CandidateRow = {
  id: string
  short_id: string
  goc_number: string
  full_name: string
  profession_code: string
  practice_name: string | null
  practice_address_line1: string | null
  practice_postcode: string | null
  booking_link_url: string | null
  verification_status: VerificationStatus
  subscription_status: SubscriptionStatus
}

export async function runReVerification(): Promise<ReVerificationSummary> {
  const { rows } = await db.query<CandidateRow>(
    `select id, short_id, goc_number, full_name, profession_code,
            practice_name, practice_address_line1, practice_postcode,
            booking_link_url, verification_status, subscription_status
       from public.practitioners
      order by last_verified_at asc nulls first`,
  )
  const visible = rows.filter((row) =>
    isVisible({
      verificationStatus: row.verification_status,
      subscriptionStatus: row.subscription_status,
      minFieldsFilled: hasMinFields({
        fullName: row.full_name,
        practiceName: row.practice_name,
        practiceAddressLine1: row.practice_address_line1,
        practicePostcode: row.practice_postcode,
        bookingLinkUrl: row.booking_link_url,
      }),
    }),
  )

  const summary: ReVerificationSummary = {
    checked: 0,
    unchecked: 0,
    stillVerified: 0,
    revoked: 0,
    held: 0,
    indeterminate: 0,
  }
  const struckOff: Array<CandidateRow> = []
  const missing: Array<CandidateRow> = []
  // Set once the search has led to anybody's entry, whatever the entry said.
  let searchWorks = false
  const deadline = Date.now() + CHECK_BUDGET_MS

  for (const p of visible) {
    if (Date.now() > deadline) {
      summary.unchecked = visible.length - summary.checked
      break
    }
    summary.checked++
    // Isolated, because nobody is revoked until every check is done: one failed
    // write here would otherwise lose the whole run.
    try {
      // Forced past the 24h cache: only a fresh answer says anything about
      // whether the search works today.
      const result = await verify(
        p.profession_code as ProfessionCode,
        p.full_name,
        p.goc_number,
        { force: true },
      )

      if (result.kind === 'found-active') {
        await db.query(
          `update public.practitioners
              set last_verified_at = now(), updated_at = now()
            where id = $1`,
          [p.id],
        )
        summary.stillVerified++
        searchWorks = true
      } else if (result.kind === 'not-found' && result.listed) {
        struckOff.push(p)
        searchWorks = true
      } else if (result.kind === 'not-found') {
        missing.push(p)
      } else {
        // error | ambiguous | name-mismatch — leave untouched. The first two are
        // a register we could not read; the third is a register that still holds
        // this number under a name that has moved (issue #68). None of them is
        // evidence the Practitioner left the register, and revoking cancels a
        // subscription and issues a refund, so all three age into the stale
        // alert for a human instead.
        summary.indeterminate++
        if (
          result.kind === 'name-mismatch' ||
          (result.kind === 'ambiguous' && result.reason)
        ) {
          searchWorks = true
        }
      }
    } catch (error) {
      summary.indeterminate++
      console.error('[cron:re-verify] check failed', p.id, error)
    }
  }

  if (searchWorks && missing.length <= MAX_MISSING_PER_RUN) {
    struckOff.push(...missing)
  } else {
    summary.held = missing.length
  }

  for (const p of struckOff) {
    // Isolated so one failed revocation or refund cannot abort the weekly
    // sweep; the handler is idempotent, so a future manual replay is safe.
    // Errors surface in the structured log for operator recovery.
    try {
      await db.query(
        `update public.practitioners
            set verification_status = 'revoked',
                updated_at = now()
          where id = $1`,
        [p.id],
      )
      summary.revoked++
      // Cancel billing + notify.
      await handleRevocationRefund(p.id)
    } catch (error) {
      console.error('[cron:re-verify] revocation or refund failed', p.id, error)
    }
  }

  // Structured per-run summary — the audit trail in Vercel logs.
  console.log('[cron:re-verify]', JSON.stringify(summary))

  // Last, so an email that fails to send cannot stop a revocation or hide the
  // summary.
  if (summary.held > 0) {
    await deliverHeldRevocationsAlert(missing, summary.stillVerified)
  }

  return summary
}

export async function handleReVerifyCron(request: Request): Promise<Response> {
  const authError = cronAuthError(request, env.CRON_SECRET)
  if (authError) return authError

  return Response.json(await runReVerification())
}
