import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { db as dbApi } from '../../src/server/db'
import type { runReVerification as runFn } from '../../src/server/reverify-cron'

// Issue #95: the register answers "0 Results" both for somebody who has left
// and for a search field it no longer knows. These run the sweep against a
// stubbed register, so the flags are set before the dynamic imports below.
// Stripe stays mocked.
process.env.GOC_MOCK = 'false'
process.env.ALERT_MOCK = 'false'
process.env.OPERATOR_ALERT_EMAIL = 'ops@example.co.uk'
process.env.RESEND_API_KEY = 're_test_dummy'

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/goc/${name}`, import.meta.url)),
    'utf8',
  )
}

const searchHtml = fixture('search-one-result.html')
const noResultsHtml = fixture('search-no-results.html')
const foundActiveHtml = fixture('found-active.html')
const suspendedHtml = fixture('detail-suspended.html')
const decisionHtml = fixture('detail-fitness-to-practise.html')

// The registrant in the saved pages, and numbers nobody holds.
const REGISTERED = { goc: 'D-17909', name: 'Ethan Belson' }
const GONE = ['ZZ-950001', 'ZZ-950002', 'ZZ-950003', 'ZZ-950004']
// The registrants in the other two saved entries.
const SUSPENDED = '01-90001'
const UNDER_DECISION = '01-90002'

// The one-result page for another number, linking to an entry id of its own.
function searchFinds(goc: string, idStart: string): string {
  return searchHtml.replaceAll('D-17909', goc).replaceAll('094A142D', idStart)
}

let runReVerification: typeof runFn
let db: typeof dbApi
let startedAt: Date

type SentEmail = { to: string; subject: string; text: string }

// The sweep covers every visible row in the shared database, not only the ones
// seeded here. `search` answers null for a number the register fails on, which
// leaves that row out of the test.
function stubFetch(
  search: (goc: string) => string | null,
  emailStatus = 200,
): Array<SentEmail> {
  const sent: Array<SentEmail> = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === 'https://api.resend.com/emails') {
      sent.push(JSON.parse(init?.body as string) as SentEmail)
      return new Response(null, { status: emailStatus })
    }
    if (url === 'https://str.optical.org/registrant/list') {
      const body = JSON.parse(init?.body as string) as {
        filters: Array<{ Value: string }>
      }
      const html = search(body.filters[0].Value)
      return new Response(html ?? 'Oops!', {
        status: html === null ? 500 : 200,
      })
    }
    if (url.includes('194A142D')) return new Response(suspendedHtml)
    if (url.includes('294A142D')) return new Response(decisionHtml)
    return new Response(foundActiveHtml)
  })
  return sent
}

function working(goc: string): string | null {
  if (goc === REGISTERED.goc) return searchHtml
  if (goc === SUSPENDED) return searchFinds(goc, '194A142D')
  if (goc === UNDER_DECISION) return searchFinds(goc, '294A142D')
  return GONE.includes(goc) ? noResultsHtml : null
}

async function seedVisible(
  goc: string,
  fullName = 'Gone Away',
  lastVerifiedDaysAgo = 7,
): Promise<void> {
  const shortId = `rg-test-${goc}`
  await db.query(
    `insert into public.practitioners
       (short_id, full_name, goc_number, profession_code, email,
        practice_name, practice_address_line1, practice_postcode,
        booking_link_url, verification_status, subscription_status,
        stripe_subscription_id, last_verified_at)
     values ($1, $2, $3, 'optician', $4,
        'RG Practice', '1 Register Street', 'EC2V 6AA',
        'https://example.co.uk/book', 'verified', 'active',
        $5, now() - make_interval(days => $6))`,
    [
      shortId,
      fullName,
      goc,
      `${shortId}@example.com`,
      `sub_${shortId}`,
      lastVerifiedDaysAgo,
    ],
  )
}

async function statuses(): Promise<Array<string>> {
  const { rows } = await db.query<{ status: string }>(
    `select verification_status || '/' || subscription_status as status
       from public.practitioners
      where short_id like 'rg-test-%'
      order by goc_number`,
  )
  return rows.map((row) => row.status)
}

// Also drops the verifications recorded for other visible rows: left behind,
// they would answer for those numbers from the 24h cache.
async function cleanup(): Promise<void> {
  await db.query(
    "delete from public.practitioners where short_id like 'rg-test-%'",
  )
  await db.query('delete from public.verifications where scraped_at >= $1', [
    startedAt,
  ])
}

beforeAll(async () => {
  runReVerification = (await import('../../src/server/reverify-cron'))
    .runReVerification
  db = (await import('../../src/server/db')).db
  startedAt = (await db.query<{ now: Date }>('select now()')).rows[0].now
})

beforeEach(cleanup)
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(cleanup)

describe('runReVerification against the register', () => {
  it('revokes nobody when every search returns zero, and tells the operator', async () => {
    const sent = stubFetch(() => noResultsHtml)
    await seedVisible(GONE[0])
    await seedVisible(REGISTERED.goc, REGISTERED.name)

    const summary = await runReVerification()

    expect(summary).toMatchObject({
      stillVerified: 0,
      revoked: 0,
      held: summary.checked,
    })
    expect(await statuses()).toEqual(['verified/active', 'verified/active'])
    expect(sent.map((email) => email.to)).toEqual(['ops@example.co.uk'])
    expect(sent[0].text).toContain(`rg-test-${GONE[0]}`)
    expect(sent[0].text).toContain(REGISTERED.name)
    // What the operator types into the register's own search.
    expect(sent[0].text).toContain(`GOC ${REGISTERED.goc}`)
  })

  it('still logs the run when the email to the operator fails', async () => {
    const log = vi.spyOn(console, 'log')
    stubFetch(() => noResultsHtml, 500)
    await seedVisible(GONE[0])

    await expect(runReVerification()).rejects.toThrow('Resend')

    expect(log).toHaveBeenCalledWith(
      '[cron:re-verify]',
      expect.stringContaining('"unchecked":0'),
    )
  })

  it('does not count a cached answer as proof that the search works', async () => {
    const sent = stubFetch((goc) =>
      working(goc) === null ? null : noResultsHtml,
    )
    await seedVisible(GONE[0])
    await seedVisible(REGISTERED.goc, REGISTERED.name)
    await db.query(
      `insert into public.verifications (goc_number, status, result)
       values ($1, 'verified', $2)`,
      [
        REGISTERED.goc,
        JSON.stringify({
          kind: 'found-active',
          registrationNumber: REGISTERED.goc,
          registrantName: REGISTERED.name,
        }),
      ],
    )

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 0, revoked: 0, held: 2 })
    expect(await statuses()).toEqual(['verified/active', 'verified/active'])
    expect(sent.map((email) => email.to)).toEqual(['ops@example.co.uk'])
  })

  it('revokes nobody when more are missing than one run may revoke', async () => {
    const sent = stubFetch(working)
    for (const goc of GONE) await seedVisible(goc)
    await seedVisible(REGISTERED.goc, REGISTERED.name)

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 1, revoked: 0, held: 4 })
    expect(await statuses()).toEqual(Array(5).fill('verified/active'))
    expect(sent.map((email) => email.to)).toEqual(['ops@example.co.uk'])
  })

  it('revokes a few when the same run finds somebody else', async () => {
    // Every notice fails to send: one failure must not stop the next person.
    const sent = stubFetch(working, 500)
    const gone = GONE.slice(0, 3)
    for (const goc of gone) await seedVisible(goc)
    await seedVisible(REGISTERED.goc, REGISTERED.name)

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 1, revoked: 3, held: 0 })
    expect(await statuses()).toEqual([
      'verified/active',
      ...Array(3).fill('revoked/canceled'),
    ])
    expect(sent.map((email) => email.to).sort()).toEqual(
      gone.map((goc) => `rg-test-${goc}@example.com`),
    )
  })

  // "Suspended" is read off their own entry, so no fault in the search can
  // explain it.
  it('revokes a suspended Practitioner even when the missing are held', async () => {
    const sent = stubFetch(working)
    await seedVisible(SUSPENDED)
    for (const goc of GONE) await seedVisible(goc)

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 0, revoked: 1, held: 4 })
    expect(await statuses()).toEqual([
      'revoked/canceled',
      ...Array(4).fill('verified/active'),
    ])
    const alert = sent.find((email) => email.to === 'ops@example.co.uk')
    expect(alert?.text).toContain(`rg-test-${GONE[0]}`)
    expect(alert?.text).not.toContain(`rg-test-${SUSPENDED}`)
  })

  it.each([
    ['a suspended entry', SUSPENDED, 'Gone Away', 2],
    ['an entry under another name', REGISTERED.goc, 'Somebody Else', 1],
    ['an entry with a decision to read', UNDER_DECISION, 'Priya Lane', 1],
  ])('takes %s as proof that the search works', async (...args) => {
    const [, goc, fullName, revoked] = args
    stubFetch(working)
    await seedVisible(goc, fullName)
    await seedVisible(GONE[0])

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 0, revoked, held: 0 })
  })

  it('does not take a page it cannot read as proof that the search works', async () => {
    stubFetch((goc) => (goc === REGISTERED.goc ? '' : working(goc)))
    await seedVisible(REGISTERED.goc, REGISTERED.name)
    await seedVisible(GONE[0])

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 0, revoked: 0, held: 1 })
  })

  it('carries on when one check cannot be saved', async () => {
    // Postgres refuses a NUL character in jsonb, so saving this page throws.
    stubFetch((goc) => (goc === GONE[1] ? '\0' : working(goc)))
    await seedVisible(GONE[0])
    await seedVisible(GONE[1], 'Gone Away', 5000)
    await seedVisible(REGISTERED.goc, REGISTERED.name)

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 1, revoked: 1, held: 0 })
    // Everybody else, the one that could not be saved included.
    expect(summary.indeterminate).toBe(summary.checked - 2)
    expect(await statuses()).toEqual([
      'verified/active',
      'revoked/canceled',
      'verified/active',
    ])
  })

  it('acts on what it has when time runs out, oldest check first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    stubFetch((goc) => {
      if (goc === GONE[0]) vi.setSystemTime(Date.now() + 10 * 60_000)
      return working(goc)
    })
    await seedVisible(GONE[1], 'Gone Away', 7)
    await seedVisible(GONE[0], 'Gone Away', 5000)
    await seedVisible(REGISTERED.goc, REGISTERED.name, 5001)

    const summary = await runReVerification()

    expect(summary).toMatchObject({ stillVerified: 1, revoked: 1, held: 0 })
    expect(summary.unchecked).toBeGreaterThanOrEqual(1)
    expect(await statuses()).toEqual([
      'verified/active',
      'revoked/canceled',
      'verified/active',
    ])
  })
})
