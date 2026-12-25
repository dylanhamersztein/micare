// Server-only implementation of the `verification` deep module. `verify` is
// the public entry point: the signup orchestrator calls it, so does the
// weekly re-verification cron, and so does the operator's manual re-run for a
// stuck-pending Practitioner (ADR-0014). It hides the GOC register scrape, the
// GOC_MOCK toggle, network retries inside a 10s budget, and the 24h re-scrape
// suppression cache backed by the append-only `verifications` table.
// Integration tests call `verify` directly; src/server/signup.ts wraps it in a
// thin createServerFn shim.

import { env } from '../env.server'
import {
  GOC_SEARCH_URL,
  gocDetailUrl,
  gocSearchBody,
  parseGocRegisterPage,
  parseGocSearchResults,
} from '../goc-register'
import {
  applyNameMatch,
  mockVerify,
  verificationOutcome,
} from '../verification'
import type { ProfessionCode, VerificationResult } from '../verification'
import { db } from './db'

const VERIFY_BUDGET_MS = 10_000
const MAX_ATTEMPTS = 3

// The 24h re-scrape suppression cache. Returns the most recent verification
// recorded for this GOC number within the last 24 hours, or null if there is
// none — in which case the caller performs a fresh attempt.
async function findCachedVerification(
  regNumber: string,
): Promise<VerificationResult | null> {
  const result = await db.query<{ result: VerificationResult }>(
    `select result
       from public.verifications
       where goc_number = $1
         and scraped_at > now() - interval '24 hours'
       order by scraped_at desc
       limit 1`,
    [regNumber],
  )
  return result.rows.at(0)?.result ?? null
}

// Appends one row to `verifications` for a real attempt. Cache hits never
// call this — a row is written once per actual scrape/mock, not per call.
async function recordVerification(input: {
  profession: ProfessionCode
  fullName: string
  regNumber: string
  result: VerificationResult
  rawHtml: string | null
  evidenceUrl: string | null
}): Promise<void> {
  const snapshot = {
    submittedName: input.fullName,
    profession: input.profession,
    source: env.GOC_MOCK ? 'mock' : 'goc-register',
    rawHtml: input.rawHtml,
  }
  await db.query(
    `insert into public.verifications
       (practitioner_id, goc_number, status, result, raw_register_snapshot, evidence_url)
     values (null, $1, $2, $3::jsonb, $4::jsonb, $5)`,
    [
      input.regNumber,
      verificationOutcome(input.result),
      JSON.stringify(input.result),
      JSON.stringify(snapshot),
      input.evidenceUrl,
    ],
  )
}

// Signup-time verification rows are written before any practitioners row
// exists (migration 0002), so whoever creates the Practitioner claims them
// afterwards — checkout for a verified prospect, signup itself for a pending
// one. Keyed by GOC number, and only ever fills a null.
export async function linkVerificationsToPractitioner(
  gocNumber: string,
  practitionerId: string,
): Promise<void> {
  await db.query(
    `update public.verifications
        set practitioner_id = $1
      where goc_number = $2
        and practitioner_id is null`,
    [practitionerId, gocNumber],
  )
}

type RegisterLookup = {
  result: VerificationResult
  rawHtml: string | null
  evidenceUrl: string | null
}

async function fetchRegisterHtml(
  url: string,
  init: RequestInit,
): Promise<string> {
  const response = await fetch(url, init)
  if (!response.ok) {
    throw new Error(`GOC register HTTP ${response.status}`)
  }
  return response.text()
}

// One attempt: search by GOC number, then open the entry the search found.
async function lookUpRegistrant(
  regNumber: string,
  signal: AbortSignal,
): Promise<RegisterLookup> {
  const searchHtml = await fetchRegisterHtml(GOC_SEARCH_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(gocSearchBody(regNumber)),
    signal,
  })
  const search = parseGocSearchResults(searchHtml, regNumber)
  if (search.kind !== 'match') {
    return { result: search, rawHtml: searchHtml, evidenceUrl: GOC_SEARCH_URL }
  }

  const evidenceUrl = gocDetailUrl(search.entryId)
  const detailHtml = await fetchRegisterHtml(evidenceUrl, { signal })
  return {
    result: parseGocRegisterPage(detailHtml, regNumber),
    rawHtml: detailHtml,
    evidenceUrl,
  }
}

// Looks one registration number up on the GOC public register. Every retry
// shares a single 10s deadline via one AbortController; a timeout or an
// exhausted retry budget resolves to an `error` result (never throws) so the
// signup flow can show the reassuring "system issue" message (user story 19).
async function scrapeGocRegister(regNumber: string): Promise<RegisterLookup> {
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), VERIFY_BUDGET_MS)
  let reason = 'GOC register retries exhausted'

  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await lookUpRegistrant(regNumber, controller.signal)
      } catch (error) {
        if (controller.signal.aborted) {
          reason = 'GOC register lookup timed out'
          break
        }
        reason = (error as Error).message
      }
    }
    return {
      result: { kind: 'error', registrationNumber: regNumber, reason },
      rawHtml: null,
      evidenceUrl: GOC_SEARCH_URL,
    }
  } finally {
    clearTimeout(deadline)
  }
}

export type VerifyOptions = {
  // Skips the 24h suppression cache and goes to the register. The operator's
  // manual re-verification can set this (issue #10), and the weekly cron always
  // does: it revokes on the answer, so it needs one from today (issue #95).
  // Signup has no reason to re-ask a question answered hours ago, and the cache
  // is what keeps MiCare's scrape volume off the GOC's radar.
  force?: boolean
  // A prospect pressing "Try the check again" on the signup pending panel.
  // Weaker than `force`: it skips the cache only when the cached result was
  // never an answer — an `ambiguous` or an `error`. Without it the button was
  // a guaranteed no-op for 24 hours, because the attempt that produced the
  // panel is itself what the cache replays (issue #67). A cached `verified`
  // or `not-found` is an answer, and pressing a button does not change the
  // register's mind, so those still come from the cache and the endpoint
  // cannot be pressed into a scraping lever.
  retry?: boolean
}

export async function verify(
  profession: ProfessionCode,
  fullName: string,
  regNumber: string,
  options: VerifyOptions = {},
): Promise<VerificationResult> {
  const cached = options.force ? null : await findCachedVerification(regNumber)
  if (cached && !(options.retry && verificationOutcome(cached) === 'pending')) {
    // The cache is keyed on the GOC number alone, so a cached answer says
    // what the register holds — not who asked. Re-adjudicate it against this
    // caller's name or the cache becomes a way around the check (issue #68).
    return applyNameMatch(cached, fullName)
  }

  const performed = env.GOC_MOCK
    ? {
        result: mockVerify(regNumber, fullName),
        rawHtml: null,
        evidenceUrl: null,
      }
    : await scrapeGocRegister(regNumber)
  const result = applyNameMatch(performed.result, fullName)

  await recordVerification({
    profession,
    fullName,
    regNumber,
    result,
    rawHtml: performed.rawHtml,
    evidenceUrl: performed.evidenceUrl,
  })

  return result
}
