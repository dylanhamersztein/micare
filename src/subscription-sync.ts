// `subscription-sync` deep module (pure half). Reads which subscription a
// Stripe Event is about, and maps a Subscription to the state change that
// should be applied to the Practitioner row. No IO, no SDK calls, no env reads.
// The webhook handler at /api/stripe/webhook fetches the subscription in
// between, because the status on an event is only what was true when Stripe
// sent it (ADR-0033).
//
// This is the whole ADR-0004 lifecycle for Phase 1: MiCare mirrors Stripe's
// status.
//
// `past_due` stays visible on purpose: Smart Retries runs a ~3-week dunning
// window and a failed card is usually a card problem, not a Practitioner
// leaving. A cancellation scheduled at period end needs no special case —
// Stripe keeps reporting `active` until the period actually ends and only
// then fires `customer.subscription.deleted`, so the paid-for period stays
// listed by construction. Nothing here deletes profile data; `unpaid` and
// `canceled` only hide, so resubscribing restores the same listing.

import type Stripe from 'stripe'

import type { SubscriptionStatus } from './visibility'

export type SubscriptionStateChange = {
  stripeCustomerId: string
  stripeSubscriptionId: string
  subscriptionStatus: SubscriptionStatus
}

// Nothing is expanded on the webhook side, so in practice these are bare
// strings — but Stripe types them as either, and a stray expansion must not
// crash the handler.
function asId(field: string | { id: string }): string {
  return typeof field === 'string' ? field : field.id
}

// Stripe subscription statuses that MiCare mirrors verbatim into
// `subscription_status`. Every other Stripe status (`incomplete`,
// `incomplete_expired`, `paused`) leaves the row alone rather than forcing it
// into a state ADR-0004's visibility rules never anticipated.
const MIRRORED_STATUSES = new Set<string>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
])

export function isMirroredStatus(
  status: Stripe.Subscription.Status,
): status is SubscriptionStatus & Stripe.Subscription.Status {
  return MIRRORED_STATUSES.has(status)
}

/** The change to apply, or null when Stripe's status is not one we mirror. */
export function stateChangeOf(
  subscription: Stripe.Subscription,
): SubscriptionStateChange | null {
  const { customer, id, status } = subscription
  if (!isMirroredStatus(status)) return null
  return {
    stripeCustomerId: asId(customer),
    stripeSubscriptionId: id,
    subscriptionStatus: status,
  }
}

/** The subscription an event is about, or null when we don't act on it. */
export function subscriptionIdOf(event: Stripe.Event): string | null {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return event.data.object.id
    case 'invoice.payment_succeeded':
    case 'invoice.payment_failed': {
      // A one-off invoice has no subscription, and must never move a
      // Practitioner's subscription state.
      const details = event.data.object.parent?.subscription_details
      return details ? asId(details.subscription) : null
    }
    default:
      return null
  }
}
