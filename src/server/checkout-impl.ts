// Server-only implementation of the `checkout` orchestrator. Turns a
// verified-prospect SignupInput into a paying Practitioner: re-verifies via
// the 24h cache (so a client cannot skip verification by calling this
// directly), writes the practitioners row with the small set of fields signup
// supplies — adopting the `pending` row signup filed if there is one —
// back-fills the matching verifications.practitioner_id,
// then EITHER (mock) synthesises stripe IDs and flips subscription_status
// to active, OR (real) creates a Stripe Customer and Checkout Session and
// returns its url. Integration tests call startCheckoutImpl directly;
// src/server/checkout.ts wraps it in a thin createServerFn shim.

import { env } from '../env.server'
import type { SignupInput } from '../signup-input'
import { generateShortId } from '../slug'
import { linkVerificationsToPractitioner, verify } from './verification-impl'
import { db } from './db'
import { getStripe } from './stripe'

export type StartCheckoutResult =
  | { kind: 'stripe'; checkoutUrl: string }
  | { kind: 'mock'; redirectTo: string }

const MAX_SHORT_ID_ATTEMPTS = 5
const PROFILE_EDITOR_PATH = '/practitioner/profile-editor'

type PractitionerWrite = {
  input: SignupInput
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  subscriptionStatus: 'incomplete' | 'active'
}

// The prospect whose signup-time scrape came back unreadable already has a
// row, filed as `pending` by the signup orchestrator (ADR-0014, issue #66).
// Now the register has answered, so that row becomes the paying Practitioner
// — it keeps its id and short_id, and with them the verifications already
// linked to it. Details are re-taken from the payload checkout was called
// with, including the email the session in checkout.ts resolves by.
async function adoptPendingPractitioner(
  args: PractitionerWrite,
): Promise<{ id: string; shortId: string } | null> {
  const result = await db.query<{ id: string; short_id: string }>(
    `update public.practitioners
        set full_name = $2,
            profession_code = $3,
            email = $4,
            verification_status = 'verified',
            last_verified_at = now(),
            subscription_status = $5,
            stripe_customer_id = $6,
            stripe_subscription_id = $7,
            updated_at = now()
      where goc_number = $1
        and verification_status = 'pending'
      returning id, short_id`,
    [
      args.input.gocNumber,
      args.input.fullName,
      args.input.professionCode,
      args.input.email,
      args.subscriptionStatus,
      args.stripeCustomerId,
      args.stripeSubscriptionId,
    ],
  )
  const row = result.rows.at(0)
  return row ? { id: row.id, shortId: row.short_id } : null
}

async function insertPractitioner(
  args: PractitionerWrite,
): Promise<{ id: string; shortId: string }> {
  for (let attempt = 1; attempt <= MAX_SHORT_ID_ATTEMPTS; attempt++) {
    const shortId = generateShortId()
    try {
      const result = await db.query<{ id: string; short_id: string }>(
        `insert into public.practitioners (
           short_id, full_name, goc_number, profession_code, email,
           verification_status, last_verified_at,
           subscription_status, stripe_customer_id, stripe_subscription_id
         ) values (
           $1, $2, $3, $4, $5,
           'verified', now(),
           $6, $7, $8
         )
         returning id, short_id`,
        [
          shortId,
          args.input.fullName,
          args.input.gocNumber,
          args.input.professionCode,
          args.input.email,
          args.subscriptionStatus,
          args.stripeCustomerId,
          args.stripeSubscriptionId,
        ],
      )
      return { id: result.rows[0].id, shortId: result.rows[0].short_id }
    } catch (error) {
      // 23505 = unique_violation. Retry on short_id collisions only.
      const code = (error as { code?: string }).code
      const detail = (error as { detail?: string }).detail ?? ''
      if (code === '23505' && detail.includes('short_id')) continue
      throw error
    }
  }
  throw new Error('Failed to allocate a unique short_id after retries')
}

async function recordPractitioner(
  args: PractitionerWrite,
): Promise<{ id: string; shortId: string }> {
  return (await adoptPendingPractitioner(args)) ?? insertPractitioner(args)
}

export async function startCheckoutImpl(
  data: SignupInput,
): Promise<StartCheckoutResult & { practitionerId: string }> {
  const verification = await verify(
    data.professionCode,
    data.fullName,
    data.gocNumber,
  )
  if (verification.kind !== 'found-active') {
    throw new Error(
      `Cannot start checkout: GOC ${data.gocNumber} is not verified (${verification.kind})`,
    )
  }

  if (env.VITE_STRIPE_MOCK) {
    const customerId = `cus_mock_${generateShortId(12)}`
    const subscriptionId = `sub_mock_${generateShortId(12)}`
    const practitioner = await recordPractitioner({
      input: data,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      subscriptionStatus: 'active',
    })
    await linkVerificationsToPractitioner(data.gocNumber, practitioner.id)
    // No short_id on the hand-off: the editor resolves the Practitioner from
    // the sealed session (ADR-0006), which src/server/checkout.ts mints.
    return {
      kind: 'mock',
      redirectTo: PROFILE_EDITOR_PATH,
      practitionerId: practitioner.id,
    }
  }

  const stripe = getStripe()
  const customer = await stripe.customers.create({
    email: data.email,
    name: data.fullName,
    metadata: { goc_number: data.gocNumber },
  })

  const practitioner = await recordPractitioner({
    input: data,
    stripeCustomerId: customer.id,
    stripeSubscriptionId: null,
    subscriptionStatus: 'incomplete',
  })
  await linkVerificationsToPractitioner(data.gocNumber, practitioner.id)

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customer.id,
    client_reference_id: practitioner.id,
    line_items: [{ price: env.STRIPE_PRICE_ID!, quantity: 1 }],
    success_url: `${env.APP_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${env.APP_URL}/checkout/cancel`,
  })

  if (!session.url) {
    throw new Error('Stripe Checkout Session created without a url')
  }

  return {
    kind: 'stripe',
    checkoutUrl: session.url,
    practitionerId: practitioner.id,
  }
}
