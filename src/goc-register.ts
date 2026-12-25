// Pure half of the GOC register lookup: what to ask str.optical.org, and how
// to read what it says. No IO — unit-testable from saved HTML fixtures. Uses
// node-html-parser, so this module is server-only by convention: routes must
// never import it (it would bloat the client bundle).
//
// A lookup is two requests (ADR-0031). The register's own search page POSTs
// JSON to /registrant/list and gets back an HTML fragment listing matches;
// each match links to a detail page. The fragment has the status but not the
// fitness-to-practise decisions, so the verdict is read off the detail page.
//
// One rule runs through both parsers: `not-found` is only for an answer we
// recognise. The weekly sweep revokes and refunds on it, so anything we cannot
// read is `ambiguous`, which leaves the Practitioner alone and asks a human.
// "0 Results" is also what a renamed search field gets, and one page cannot
// show which it is, so the sweep judges that from the whole run (issue #95).

import { parse } from 'node-html-parser'
import type { HTMLElement as ParsedElement } from 'node-html-parser'

import type { VerificationResult } from './verification'

const GOC_REGISTER_ORIGIN = 'https://str.optical.org'

export const GOC_SEARCH_URL = `${GOC_REGISTER_ORIGIN}/registrant/list`

const ENTRY_LINK_PATTERN =
  /^\/Registrant\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\?|$)/i
const RESULT_COUNT_PATTERN = /\((\d+) Results?\)/i

// The "Registered as" values that make somebody an optician. The register also
// holds students, whose entries read "Registered" like anybody else's.
const QUALIFIED_ROLES = new Set(['optometrist', 'dispensing optician'])
const STUDENT_ROLES = new Set([
  'student optometrist',
  'student dispensing optician',
])

// The body the register's search page sends for a GOC number. The match is
// exact. `sorting` has to be a string: an array is answered with HTTP 500.
export function gocSearchBody(regNumber: string) {
  return {
    filters: [
      {
        IndexFilterId: 'Registrant',
        Column: 'Pin',
        Display: 'GOC number',
        AdditionalText: null,
        AllowMultiple: 'true',
        Type: 'text',
        WildcardStart: false,
        WildcardEnd: false,
        SoundsLike: false,
        SoundsLikeEnabled: false,
        SoundsLikeDefault: false,
        SelectItems: null,
        Value: regNumber,
      },
    ],
    sorting: '',
    bounds: null,
    indexFilterId: 'Registrant',
    page: 0,
  }
}

export function gocDetailUrl(entryId: string): string {
  return `${GOC_REGISTER_ORIGIN}/Registrant/${entryId}?filterId=Registrant`
}

// Strips formatting differences (spaces, hyphens, case) so "D-17909",
// "d 17909" and "D17909" all compare equal.
function normalizeNumber(value: string): string {
  return value.replace(/[^a-z0-9]/gi, '').toLowerCase()
}

export type GocSearchResult =
  | { kind: 'match'; entryId: string }
  | Extract<VerificationResult, { kind: 'not-found' | 'ambiguous' }>

export function parseGocSearchResults(
  html: string,
  regNumber: string,
): GocSearchResult {
  const ambiguous = {
    kind: 'ambiguous',
    registrationNumber: regNumber,
  } as const
  const root = parse(html)
  const count = root
    .querySelector('#searchResultCount')
    ?.text.match(RESULT_COUNT_PATTERN)?.[1]
  const entries = root.querySelectorAll('#search-results li.media')

  if (count === '0' && entries.length === 0) {
    return { kind: 'not-found', registrationNumber: regNumber }
  }
  if (count !== '1' || entries.length !== 1) return ambiguous

  // Each entry is headed "Ethan Belson (D-17909)".
  const heading = entries[0].querySelector('strong')?.text ?? ''
  const listedNumber = heading.match(/\(([^()]+)\)\s*$/)?.[1] ?? ''
  if (normalizeNumber(listedNumber) !== normalizeNumber(regNumber)) {
    return ambiguous
  }

  // Only the id is taken from the page. The URL we fetch is built from it, so
  // the register's markup cannot send the server anywhere else.
  const entryId = entries[0]
    .querySelectorAll('a')
    .map((link) => link.getAttribute('href')?.match(ENTRY_LINK_PATTERN)?.[1])
    .find((id) => id !== undefined)

  return entryId === undefined ? ambiguous : { kind: 'match', entryId }
}

// Reads the <span> value paired with an aria-labelled media-body block. The
// aria-labels are the page's accessibility names, so they are the most stable
// hooks available short of the GOC publishing an API.
function readFieldValue(card: ParsedElement, ariaLabel: string): string | null {
  const span = card.querySelector(`[aria-label="${ariaLabel}"] span.d-block`)
  return span ? span.text.trim() : null
}

export function parseGocRegisterPage(
  html: string,
  regNumber: string,
): VerificationResult {
  const ambiguous = {
    kind: 'ambiguous',
    registrationNumber: regNumber,
  } as const
  const notFound = {
    kind: 'not-found',
    registrationNumber: regNumber,
    listed: true,
  } as const

  const card = parse(html).querySelector('div.card-body')
  if (!card) return ambiguous

  const target = normalizeNumber(regNumber)
  const cardNumber = readFieldValue(card, 'GOC Number')
  if (cardNumber === null || normalizeNumber(cardNumber) !== target) {
    return ambiguous
  }

  // Compared whole, never searched: "Not registered" contains "registered".
  const status = readFieldValue(card, 'Registration Status')?.toLowerCase()
  if (status === 'suspended') return notFound
  if (status !== 'registered') return ambiguous

  // Can be several, e.g. "Dispensing Optician, Student Optometrist".
  const roles = (readFieldValue(card, 'Registered as') ?? '')
    .toLowerCase()
    .split(',')
    .map((role) => role.trim())
  if (!roles.some((role) => QUALIFIED_ROLES.has(role))) {
    return roles.every((role) => STUDENT_ROLES.has(role)) ? notFound : ambiguous
  }

  // The registrant name lives in the card heading, e.g.
  // <h1 id="detail-title"><strong>Ethan Belson </strong> <br/><strong>D-17909</strong></h1>.
  // Take the first <strong> whose text is not the GOC number. The name is half
  // the check (issue #68), so without one there is no verdict to give.
  const registrantName = card
    .querySelectorAll('#detail-title strong')
    .map((node) => node.text.trim())
    .find((text) => text.length > 0 && !normalizeNumber(text).includes(target))
  if (registrantName === undefined) return ambiguous

  // "None", or a list of links to determinations. Conditions on practice are
  // published only inside those documents — the status still says
  // "Registered" — so a person has to read them.
  const decisions = card.querySelector('[aria-label="FTP Decisions"]')
  if (!decisions) return ambiguous
  if (readFieldValue(card, 'FTP Decisions')?.toLowerCase() !== 'none') {
    return decisions.querySelector('a')
      ? { ...ambiguous, reason: 'fitness-to-practise-decision' }
      : ambiguous
  }

  return {
    kind: 'found-active',
    registrationNumber: regNumber,
    registrantName,
  }
}
