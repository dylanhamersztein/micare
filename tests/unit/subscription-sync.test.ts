import type Stripe from 'stripe'
import { describe, expect, it } from 'vitest'

import { stateChangeOf, subscriptionIdOf } from '../../src/subscription-sync'

function event(type: string, object: object): Stripe.Event {
  return { id: 'evt_test', type, data: { object } } as Stripe.Event
}

function subscription(status: Stripe.Subscription.Status): Stripe.Subscription {
  return { id: 'sub_123', customer: 'cus_123', status } as Stripe.Subscription
}

describe('subscriptionIdOf', () => {
  it.each([
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
  ])('reads the subscription itself from %s', (type) => {
    expect(subscriptionIdOf(event(type, { id: 'sub_123' }))).toBe('sub_123')
  })

  it('returns null for unhandled event types', () => {
    expect(
      subscriptionIdOf(event('customer.created', { id: 'cus_other' })),
    ).toBeNull()
  })
})

describe('stateChangeOf', () => {
  it.each(['active', 'trialing', 'past_due', 'unpaid', 'canceled'] as const)(
    'mirrors %s',
    (status) => {
      expect(stateChangeOf(subscription(status))).toEqual({
        stripeCustomerId: 'cus_123',
        stripeSubscriptionId: 'sub_123',
        subscriptionStatus: status,
      })
    },
  )

  it('keeps a subscription that is set to cancel at period end active', () => {
    expect(
      stateChangeOf({ ...subscription('active'), cancel_at_period_end: true }),
    ).toMatchObject({ subscriptionStatus: 'active' })
  })

  it.each(['incomplete', 'incomplete_expired', 'paused'] as const)(
    'returns null for %s, leaving the row untouched',
    (status) => {
      expect(stateChangeOf(subscription(status))).toBeNull()
    },
  )
})
