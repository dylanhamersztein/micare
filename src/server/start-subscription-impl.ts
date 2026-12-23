// Starts a subscription for a Practitioner who already has an account: one who
// left Stripe Checkout, one whose subscription ended, or one the operator
// verified by hand. It reuses their row and their Stripe Customer, so the same
// listing comes back (ADR-0032). Signup cannot do this: it has no proof of who
// is asking, and a name and GOC number are public.

import { env } from '../env.server'
import { generateShortId } from '../slug'
import { canStartSubscription } from '../subscription-status'
import { isMirroredStatus } from '../subscription-sync'
import { createCheckoutSession } from './checkout-impl'
import { db } from './db'
import { findPractitionerByEmail } from './practitioner-account'
import type { PractitionerAccount } from './practitioner-account'
import { getStripe } from './stripe'
import { linkVerificationsToPractitioner, verify } from './verification-impl'
import { applyStateChange } from './webhook-handler'

export type StartSubscriptionResult =
  | { kind: 'ok'; url: string }
  | { kind: 'not-verified' }

/** Where to go when there is nothing to pay: it shows how things stand now. */
const DASHBOARD: StartSubscriptionResult = { kind: 'ok', url: '/dashboard' }

async function createCustomer(account: PractitionerAccount): Promise<string> {
  const customerId = env.VITE_STRIPE_MOCK
    ? `cus_mock_${generateShortId(12)}`
    : (
        await getStripe().customers.create(
          {
            email: account.email,
            name: account.fullName,
            metadata: { goc_number: account.gocNumber },
          },
          // Two presses at once get one Customer. With two, the webhook could
          // not find the row for the one that was not stored.
          { idempotencyKey: `practitioner-customer-${account.id}` },
        )
      ).id
  await db.query(
    `update public.practitioners
        set stripe_customer_id = $2, updated_at = now()
      where id = $1`,
    [account.id, customerId],
  )
  return customerId
}

export async function startSubscriptionImpl(
  email: string,
): Promise<StartSubscriptionResult | null> {
  const account = await findPractitionerByEmail(email)
  if (!account) return null
  if (!canStartSubscription(account)) return DASHBOARD

  // The row can be behind Stripe when a webhook is late or lost. Stripe is the
  // system of record (ADR-0010), so ask it before selling a second one.
  if (!env.VITE_STRIPE_MOCK && account.stripeCustomerId) {
    const { data } = await getStripe().subscriptions.list({
      customer: account.stripeCustomerId,
    })
    for (const { id, status } of data) {
      if (!isMirroredStatus(status)) continue
      await applyStateChange({
        stripeCustomerId: account.stripeCustomerId,
        stripeSubscriptionId: id,
        subscriptionStatus: status,
      })
      return DASHBOARD
    }
  }

  // The weekly sweep covers visible Practitioners only, so nobody has checked
  // this one since their listing was hidden.
  const verification = await verify(
    account.professionCode,
    account.fullName,
    account.gocNumber,
    { retry: true },
  )
  await linkVerificationsToPractitioner(account.gocNumber, account.id)
  if (verification.kind !== 'found-active') {
    // The stale alert covers visible Practitioners only, so without this line
    // nobody would know that one of these is stuck.
    console.log(
      '[start-subscription] refused',
      JSON.stringify({
        practitionerId: account.id,
        result: verification.kind,
      }),
    )
    return { kind: 'not-verified' }
  }
  await db.query(
    `update public.practitioners
        set last_verified_at = now(), updated_at = now()
      where id = $1`,
    [account.id],
  )

  const customerId = account.stripeCustomerId ?? (await createCustomer(account))

  if (env.VITE_STRIPE_MOCK) {
    await applyStateChange({
      stripeCustomerId: customerId,
      stripeSubscriptionId: `sub_mock_${generateShortId(12)}`,
      subscriptionStatus: 'active',
    })
    return DASHBOARD
  }

  // A Checkout page stays payable for a day. Opening a second beside it would
  // let one Practitioner pay for two subscriptions.
  const open = await getStripe().checkout.sessions.list({
    customer: customerId,
    status: 'open',
    limit: 1,
  })
  return {
    kind: 'ok',
    url:
      open.data.at(0)?.url ??
      (await createCheckoutSession(customerId, account.id)),
  }
}
