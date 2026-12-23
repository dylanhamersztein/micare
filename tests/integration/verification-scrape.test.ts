import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { db as dbApi } from '../../src/server/db'
import type { verify as verifyFn } from '../../src/server/verification-impl'

// This file exercises the GOC_MOCK=false path. env.server.ts reads GOC_MOCK
// once, at first import — so the flag is set BEFORE the dynamic import of
// verification-impl below. Vitest isolates the module registry per test file,
// so this does not affect other suites.
process.env.GOC_MOCK = 'false'
// The register needs no credential, so turning the mock off must be enough.
delete process.env.GOC_API_KEY

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/goc/${name}`, import.meta.url)),
    'utf8',
  )
}

const searchHtml = fixture('search-one-result.html')
const noResultsHtml = fixture('search-no-results.html')
const foundActiveHtml = fixture('found-active.html')

const SEARCH_URL = 'https://str.optical.org/registrant/list'
const DETAIL_URL =
  'https://str.optical.org/Registrant/094A142D-CD49-EB11-A812-00224801C499?filterId=Registrant'

// Must match the registration number shown in found-active.html (see
// tests/unit/goc-register.test.ts).
const FOUND_ACTIVE_NUMBER = 'D-17909'
// The registrant that page belongs to. Since issue #68 the submitted name is
// matched against it, so the scrape path only verifies for this person.
const FOUND_ACTIVE_NAME = 'Ethan Belson'

let verify: typeof verifyFn
let db: typeof dbApi

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html' },
  })
}

// A lookup is two requests: the search, then the entry it points at.
function registerServesEntry(): void {
  vi.mocked(fetch)
    .mockResolvedValueOnce(htmlResponse(searchHtml))
    .mockResolvedValueOnce(htmlResponse(foundActiveHtml))
}

beforeAll(async () => {
  verify = (await import('../../src/server/verification-impl')).verify
  db = (await import('../../src/server/db')).db
})

describe('verify (GOC scrape path)', () => {
  beforeEach(async () => {
    await db.query('delete from public.verifications where goc_number = $1', [
      FOUND_ACTIVE_NUMBER,
    ])
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('searches by GOC number, then reads the entry it finds', async () => {
    registerServesEntry()

    const result = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )

    expect(result.kind).toBe('found-active')
    expect(fetch).toHaveBeenCalledTimes(2)
    const [searchUrl, search] = vi.mocked(fetch).mock.calls[0]
    expect(searchUrl).toBe(SEARCH_URL)
    expect(search).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    expect(JSON.parse(search?.body as string)).toMatchObject({
      filters: [{ Column: 'Pin', Value: FOUND_ACTIVE_NUMBER }],
      sorting: '',
    })
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe(DETAIL_URL)

    const { rows } = await db.query<{ evidence_url: string }>(
      'select evidence_url from public.verifications where goc_number = $1',
      [FOUND_ACTIVE_NUMBER],
    )
    expect(rows).toEqual([{ evidence_url: DETAIL_URL }])
  })

  it('returns not-found without a second request when nothing matches', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(htmlResponse(noResultsHtml))

    const result = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )

    expect(result.kind).toBe('not-found')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retries the lookup when the entry page fails once', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(htmlResponse(searchHtml))
      .mockResolvedValueOnce(htmlResponse('Oops!', 500))
    registerServesEntry()

    const result = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )

    expect(result.kind).toBe('found-active')
  })

  it('returns error, never not-found, when the register stays down', async () => {
    vi.mocked(fetch).mockImplementation(async () => htmlResponse('Oops!', 500))

    const result = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )

    expect(result).toEqual({
      kind: 'error',
      registrationNumber: FOUND_ACTIVE_NUMBER,
      reason: 'GOC register HTTP 500',
    })
  })

  it('rejects a scraped registration claimed under somebody else’s name', async () => {
    registerServesEntry()

    const result = await verify('optician', 'Jane Smith', FOUND_ACTIVE_NUMBER)

    // The GOC register is public and searchable, which is the whole reason
    // MiCare can scrape it — so a number alone proves nothing about who is
    // typing it (issue #68).
    expect(result.kind).toBe('name-mismatch')
  })

  it('serves a second call within 24h from cache without a fresh request', async () => {
    registerServesEntry()

    const first = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )
    const second = await verify(
      'optician',
      FOUND_ACTIVE_NAME,
      FOUND_ACTIVE_NUMBER,
    )

    expect(second).toEqual(first)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
