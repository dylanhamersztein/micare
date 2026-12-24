// /api/stripe/webhook handler — pulled out of the route file so the
// integration test can drive it with a Request directly. Signature
// verification is delegated to stripe.webhooks.constructEvent, which throws
// on a missing or mismatched signature; the catch returns HTTP 400 so
// Stripe will not retry a fundamentally-broken delivery. The stripe_events
// ledger holds the events that were applied: a replay finds its event_id
// already present and returns 200 without re-applying the change. Anything that
// throws before that leaves no ledger row, so Stripe's retry starts over
// (ADR-0033).

import { db } from './db'
import { getStripe } from './stripe'
import { env } from '../env.server'
import { stateChangeOf, subscriptionIdOf } from '../subscription-sync'
import type { SubscriptionStateChange } from '../subscription-sync'

async function wasApplied(eventId: string): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from public.stripe_events where event_id = $1',
    [eventId],
  )
  return rows.length > 0
}

async function recordApplied(
  eventId: string,
  eventType: string,
): Promise<void> {
  await db.query(
    `insert into public.stripe_events (event_id, event_type)
     values ($1, $2)
     on conflict (event_id) do nothing`,
    [eventId, eventType],
  )
}

// A Practitioner who restarts keeps their Customer (ADR-0032), so the end of
// their old subscription must not cancel the one that replaced it.
export async function applyStateChange(
  change: SubscriptionStateChange,
): Promise<void> {
  await db.query(
    `update public.practitioners
        set subscription_status = $1,
            stripe_subscription_id = $2,
            updated_at = now()
      where stripe_customer_id = $3
        and ($1 <> 'canceled'
             or stripe_subscription_id is null
             or stripe_subscription_id = $2)`,
    [
      change.subscriptionStatus,
      change.stripeSubscriptionId,
      change.stripeCustomerId,
    ],
  )
}

export async function handleStripeWebhook(request: Request): Promise<Response> {
  const signature = request.headers.get('stripe-signature')
  if (!signature) {
    return new Response('Missing stripe-signature header', { status: 400 })
  }
  if (!env.STRIPE_WEBHOOK_SECRET) {
    return new Response('Webhook secret not configured', { status: 500 })
  }

  const rawBody = await request.text()
  const stripe = getStripe()

  let event
  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    )
  } catch {
    return new Response('Invalid signature', { status: 400 })
  }

  if (await wasApplied(event.id)) {
    return new Response(JSON.stringify({ received: true, duplicate: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const subscriptionId = subscriptionIdOf(event)
  if (subscriptionId) {
    const change = stateChangeOf(
      await stripe.subscriptions.retrieve(subscriptionId),
    )
    if (change) await applyStateChange(change)
  }

  await recordApplied(event.id, event.type)

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}
