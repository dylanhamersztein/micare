import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  gocDetailUrl,
  gocSearchBody,
  parseGocRegisterPage,
  parseGocSearchResults,
} from '../../src/goc-register'

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/goc/${name}`, import.meta.url)),
    'utf8',
  )
}

// Everything here is what str.optical.org served (issue #41). found-active and
// nameless-card are the D-17909 detail page, whole; the detail-* files are the
// registrant card alone, with the person's identity replaced; search-* are the
// fragments POST /registrant/list answers with; malformed-register is the
// GOC's own 404.
const FOUND_ACTIVE_NUMBER = 'D-17909'
const FOUND_ACTIVE_NAME = 'Ethan Belson'
const ABSENT_NUMBER = 'ZZ-999999'

describe('parseGocRegisterPage', () => {
  it('returns found-active for a registered registrant', () => {
    const result = parseGocRegisterPage(
      fixture('found-active.html'),
      FOUND_ACTIVE_NUMBER,
    )

    expect(result).toEqual({
      kind: 'found-active',
      registrationNumber: FOUND_ACTIVE_NUMBER,
      registrantName: FOUND_ACTIVE_NAME,
    })
  })

  // The page was opened from the queried number's own search result, so another
  // number on it is the register contradicting itself, not an absence. The
  // weekly sweep revokes and refunds on not-found, so this must not be one.
  it('returns ambiguous when the card shows a different registrant', () => {
    const result = parseGocRegisterPage(
      fixture('found-active.html'),
      ABSENT_NUMBER,
    )

    expect(result).toEqual({
      kind: 'ambiguous',
      registrationNumber: ABSENT_NUMBER,
    })
  })

  it('returns not-found for a suspended registrant', () => {
    expect(
      parseGocRegisterPage(fixture('detail-suspended.html'), '01-90001'),
    ).toEqual({
      kind: 'not-found',
      registrationNumber: '01-90001',
      listed: true,
    })
  })

  it.each(['Not registered', 'Registered with conditions', 'Active'])(
    'returns ambiguous for the unrecognised status "%s"',
    (status) => {
      const html = fixture('detail-suspended.html').replace('Suspended', status)

      expect(parseGocRegisterPage(html, '01-90001')).toEqual({
        kind: 'ambiguous',
        registrationNumber: '01-90001',
      })
    },
  )

  it('returns not-found for a student, who is registered but not qualified', () => {
    expect(
      parseGocRegisterPage(fixture('detail-student.html'), 'SD-90003'),
    ).toEqual({
      kind: 'not-found',
      registrationNumber: 'SD-90003',
      listed: true,
    })
  })

  it('accepts a qualified optician who is also studying', () => {
    // One of the combined values the GOC's own "Registered as" filter offers.
    const html = fixture('detail-student.html').replace(
      'Student Dispensing Optician',
      'Dispensing Optician, Student Optometrist',
    )

    expect(parseGocRegisterPage(html, 'SD-90003').kind).toBe('found-active')
  })

  it('returns ambiguous for a register it has never heard of', () => {
    const html = fixture('detail-student.html').replace(
      'Student Dispensing Optician',
      'Orthoptist',
    )

    expect(parseGocRegisterPage(html, 'SD-90003').kind).toBe('ambiguous')
  })

  it('holds a registrant with a fitness-to-practise decision, and says why', () => {
    expect(
      parseGocRegisterPage(
        fixture('detail-fitness-to-practise.html'),
        '01-90002',
      ),
    ).toEqual({
      kind: 'ambiguous',
      registrationNumber: '01-90002',
      reason: 'fitness-to-practise-decision',
    })
  })

  it.each(['Registered as', 'FTP Decisions'])(
    'returns ambiguous when the "%s" field is gone from the card',
    (label) => {
      const html = fixture('found-active.html').replace(
        `aria-label="${label}"`,
        'aria-label="Renamed"',
      )

      expect(parseGocRegisterPage(html, FOUND_ACTIVE_NUMBER)).toEqual({
        kind: 'ambiguous',
        registrationNumber: FOUND_ACTIVE_NUMBER,
      })
    },
  )

  // Issue #68: the registrant name is now half the check, so a card we cannot
  // read a name out of is a card we cannot decide on. Escalating to ambiguous
  // sends it to a human; returning found-active without a name would fail the
  // name match and reject a registrant over our own parser.
  it('returns ambiguous when the card carries no readable registrant name', () => {
    const result = parseGocRegisterPage(
      fixture('nameless-card.html'),
      FOUND_ACTIVE_NUMBER,
    )

    expect(result).toEqual({
      kind: 'ambiguous',
      registrationNumber: FOUND_ACTIVE_NUMBER,
    })
  })

  it('returns ambiguous for a page with no registrant card', () => {
    const result = parseGocRegisterPage(
      fixture('malformed-register.html'),
      FOUND_ACTIVE_NUMBER,
    )

    expect(result).toEqual({
      kind: 'ambiguous',
      registrationNumber: FOUND_ACTIVE_NUMBER,
    })
  })
})

describe('parseGocSearchResults', () => {
  const ENTRY_ID = '094A142D-CD49-EB11-A812-00224801C499'

  it('finds the entry for the queried number', () => {
    expect(
      parseGocSearchResults(
        fixture('search-one-result.html'),
        FOUND_ACTIVE_NUMBER,
      ),
    ).toEqual({ kind: 'match', entryId: ENTRY_ID })
  })

  it('returns not-found when the register counts zero results', () => {
    expect(
      parseGocSearchResults(fixture('search-no-results.html'), ABSENT_NUMBER),
    ).toEqual({ kind: 'not-found', registrationNumber: ABSENT_NUMBER })
  })

  // An empty body or an error page is the register failing to answer. Only a
  // stated zero is an absence, because not-found costs a Practitioner their
  // listing.
  it.each([
    ['an empty body', ''],
    ['an error page', fixture('malformed-register.html')],
    [
      'a zero count that still lists an entry',
      fixture('search-one-result.html').replaceAll('1 Results', '0 Results'),
    ],
    [
      'a count with no entries under it',
      fixture('search-no-results.html').replaceAll('0 Results', '1 Results'),
    ],
    [
      'more than one result',
      fixture('search-one-result.html').replaceAll('1 Results', '2 Results'),
    ],
    [
      'an entry for another number',
      fixture('search-one-result.html').replaceAll('D-17909', 'D-17908'),
    ],
    [
      'a link that is not a register entry',
      fixture('search-one-result.html').replace(
        '/Registrant/',
        'https://example.invalid/Registrant/',
      ),
    ],
  ])('returns ambiguous for %s', (_case, html) => {
    expect(parseGocSearchResults(html, FOUND_ACTIVE_NUMBER)).toEqual({
      kind: 'ambiguous',
      registrationNumber: FOUND_ACTIVE_NUMBER,
    })
  })
})

describe('the register request', () => {
  it('filters on the GOC number, with sorting as a string', () => {
    // The endpoint answers `sorting: []` with HTTP 500, which is what made it
    // look unusable the first time round.
    expect(gocSearchBody('D-17909')).toMatchObject({
      filters: [
        { IndexFilterId: 'Registrant', Column: 'Pin', Value: 'D-17909' },
      ],
      sorting: '',
      bounds: null,
      indexFilterId: 'Registrant',
      page: 0,
    })
  })

  it('addresses an entry on the register', () => {
    expect(gocDetailUrl('094A142D-CD49-EB11-A812-00224801C499')).toBe(
      'https://str.optical.org/Registrant/094A142D-CD49-EB11-A812-00224801C499?filterId=Registrant',
    )
  })
})
