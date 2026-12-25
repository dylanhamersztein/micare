import { describe, expect, it } from 'vitest'

import { hasMinFields, isRowVisible, isVisible } from '../../src/visibility'
import type {
  SubscriptionStatus,
  VerificationStatus,
  VisibilityRow,
} from '../../src/visibility'

const VERIFICATION_STATUSES: ReadonlyArray<VerificationStatus> = [
  'pending',
  'verified',
  'rejected',
  'revoked',
]

const SUBSCRIPTION_STATUSES: ReadonlyArray<SubscriptionStatus> = [
  'incomplete',
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
]

const VISIBLE_SUBSCRIPTION_STATUSES = new Set<SubscriptionStatus>([
  'active',
  'trialing',
  'past_due',
])

describe('isVisible', () => {
  for (const verificationStatus of VERIFICATION_STATUSES) {
    for (const subscriptionStatus of SUBSCRIPTION_STATUSES) {
      for (const minFieldsFilled of [true, false] as const) {
        const expected =
          verificationStatus === 'verified' &&
          VISIBLE_SUBSCRIPTION_STATUSES.has(subscriptionStatus) &&
          minFieldsFilled

        it(`returns ${expected} for ${verificationStatus} / ${subscriptionStatus} / minFieldsFilled=${minFieldsFilled}`, () => {
          expect(
            isVisible({
              verificationStatus,
              subscriptionStatus,
              minFieldsFilled,
            }),
          ).toBe(expected)
        })
      }
    }
  }

  it('is exhaustive: covers 4 × 6 × 2 = 48 combinations', () => {
    expect(
      VERIFICATION_STATUSES.length * SUBSCRIPTION_STATUSES.length * 2,
    ).toBe(48)
  })
})

describe('hasMinFields', () => {
  const complete = {
    fullName: 'Jane Smith',
    practiceName: 'Smith Optical',
    practiceAddressLine1: '12 Cheapside',
    practicePostcode: 'EC2V 6AA',
    bookingLinkUrl: 'https://example.test/book',
  }

  it('is true when every required field is present', () => {
    expect(hasMinFields(complete)).toBe(true)
  })

  it('is false when any required field is null', () => {
    expect(hasMinFields({ ...complete, practiceName: null })).toBe(false)
    expect(hasMinFields({ ...complete, bookingLinkUrl: null })).toBe(false)
  })

  it('is false when a required field is an empty string', () => {
    expect(hasMinFields({ ...complete, practicePostcode: '' })).toBe(false)
  })

  // The full name is the one required field the profile editor cannot set —
  // it is fixed at signup, so no caller varies it and every call site reads it
  // back off the row. That is exactly why the requirement was easy to lose
  // (issue #44): nothing else in the suite pins it down.
  it('is false when the full name is missing', () => {
    expect(hasMinFields({ ...complete, fullName: null })).toBe(false)
    expect(hasMinFields({ ...complete, fullName: '' })).toBe(false)
  })
})

describe('isRowVisible', () => {
  const visibleRow: VisibilityRow = {
    verification_status: 'verified',
    subscription_status: 'active',
    full_name: 'Jane Smith',
    practice_name: 'Smith Optical',
    practice_address_line1: '12 Cheapside',
    practice_postcode: 'EC2V 6AA',
    booking_link_url: 'https://example.test/book',
  }

  it('is true for a complete, verified, paying row', () => {
    expect(isRowVisible(visibleRow)).toBe(true)
  })

  it.each([
    { verification_status: 'revoked' },
    { subscription_status: 'canceled' },
    { full_name: null },
    { practice_name: null },
    { practice_address_line1: null },
    { practice_postcode: null },
    { booking_link_url: null },
  ] satisfies Array<Partial<VisibilityRow>>)('is false with %o', (change) => {
    expect(isRowVisible({ ...visibleRow, ...change })).toBe(false)
  })
})
