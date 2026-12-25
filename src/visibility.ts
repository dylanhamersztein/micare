// `visibility` deep module — the single source of truth for ADR-0002
// (verified-only) and ADR-0004 (subscription + dunning) visibility rules.
//
// A Practitioner is visible to consumers iff:
//   1. their Verification Status is `verified`, AND
//   2. their Stripe subscription is in an active dunning-tolerant state, AND
//   3. the minimum profile fields required for a useful listing are filled.

export type VerificationStatus = 'pending' | 'verified' | 'rejected' | 'revoked'

export type SubscriptionStatus =
  | 'incomplete'
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'unpaid'
  | 'canceled'

export type VisibilityInput = {
  verificationStatus: VerificationStatus
  subscriptionStatus: SubscriptionStatus
  minFieldsFilled: boolean
}

const VISIBLE_SUBSCRIPTION_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
  'active',
  'trialing',
  'past_due',
])

export function isVisible({
  verificationStatus,
  subscriptionStatus,
  minFieldsFilled,
}: VisibilityInput): boolean {
  if (verificationStatus !== 'verified') return false
  if (!VISIBLE_SUBSCRIPTION_STATUSES.has(subscriptionStatus)) return false
  return minFieldsFilled
}

export type MinFieldsInput = {
  fullName: string | null
  practiceName: string | null
  practiceAddressLine1: string | null
  practicePostcode: string | null
  bookingLinkUrl: string | null
}

// The minimum profile fields a Practitioner must fill before their listing
// is useful to a consumer. Shared by the search filter and the public
// profile resolver so both agree on what "complete enough to show" means.
export function hasMinFields({
  fullName,
  practiceName,
  practiceAddressLine1,
  practicePostcode,
  bookingLinkUrl,
}: MinFieldsInput): boolean {
  return Boolean(
    fullName &&
    practiceName &&
    practiceAddressLine1 &&
    practicePostcode &&
    bookingLinkUrl,
  )
}

export type VisibilityRow = {
  verification_status: VerificationStatus
  subscription_status: SubscriptionStatus
  full_name: string | null
  practice_name: string | null
  practice_address_line1: string | null
  practice_postcode: string | null
  booking_link_url: string | null
}

// The one mapping from `practitioners` columns to the rule above, so callers
// holding a row cannot each check a different set of fields (ADR-0024).
export function isRowVisible(row: VisibilityRow): boolean {
  return isVisible({
    verificationStatus: row.verification_status,
    subscriptionStatus: row.subscription_status,
    minFieldsFilled: hasMinFields({
      fullName: row.full_name,
      practiceName: row.practice_name,
      practiceAddressLine1: row.practice_address_line1,
      practicePostcode: row.practice_postcode,
      bookingLinkUrl: row.booking_link_url,
    }),
  })
}
