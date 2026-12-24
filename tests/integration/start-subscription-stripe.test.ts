import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { startCheckoutImpl as startCheckoutImplFn } from '../../src/server/checkout-impl'
import type { db as dbApi } from '../../src/server/db'
import type { startSubscriptionImpl as startSubscriptionImplFn } from '../../src/server/start-subscription-impl'
import type * as stripeModuleNs from '../../src/server/stripe'

// env.server.ts reads VITE_STRIPE_MOCK once at first import. Force the real
// path before any dynamic import below.
process.env.VITE_STRIPE_MOCK = 'false'
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_dummy'
process.env.STRIPE_PRICE_ID = 'price_test_29gbp'
process.env.APP_URL = 'http://localhost:3000'

let startCheckoutImpl: typeof startCheckoutImplFn
let startSubscriptionImpl: typeof startSubscriptionImplFn
let db: typeof dbApi
let stripeModule: typeof stripeModuleNs

const GOC_NUMBER = '99-000001'
const EMAIL = 'start-sub@example.co.uk'
const NEW_SESSION_URL = 'https://checkout.stripe.test/new'

const customersCreate = vi.fn()
const sessionsCreate = vi.fn()
const sessionsList = vi.fn()
const subscriptionsList = vi.fn()

async function clearTestRows(): Promise<void> {
  await db.query(
    "delete from public.verifications where goc_number like '99-%'",
  )
  await db.query(
    "delete from public.practitioners where email like '%@example.co.uk'",
  )
}

beforeAll(async () => {
  startCheckoutImpl = (await import('../../src/server/checkout-impl'))
    .startCheckoutImpl
  startSubscriptionImpl = (
    await import('../../src/server/start-subscription-impl')
  ).startSubscriptionImpl
  db = (await import('../../src/server/db')).db
  stripeModule = await import('../../src/server/stripe')
  vi.spyOn(stripeModule, 'getStripe').mockReturnValue({
    customers: { create: customersCreate },
    checkout: { sessions: { create: sessionsCreate, list: sessionsList } },
    subscriptions: { list: subscriptionsList },
  } as unknown as ReturnType<typeof stripeModule.getStripe>)
})

beforeEach(async () => {
  await clearTestRows()
  vi.clearAllMocks()
  customersCreate.mockResolvedValue({ id: 'cus_new' })
  sessionsCreate.mockResolvedValue({ url: NEW_SESSION_URL })
  sessionsList.mockResolvedValue({ data: [] })
  subscriptionsList.mockResolvedValue({ data: [] })
})

afterAll(async () => {
  await clearTestRows()
  vi.restoreAllMocks()
})

type Seed = {
  gocNumber?: string
  verificationStatus?: string
  subscriptionStatus?: string
  stripeCustomerId?: string | null
}

async function seed({
  gocNumber = GOC_NUMBER,
  verificationStatus = 'verified',
  subscriptionStatus = 'canceled',
  stripeCustomerId = 'cus_existing',
}: Seed = {}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.practitioners
       (short_id, full_name, goc_number, profession_code, email, bio,
        verification_status, subscription_status, stripe_customer_id,
        stripe_subscription_id, last_verified_at)
     values ('startsub', 'Returning Optician', $1, 'optician', $2, 'Kept bio',
        $3, $4, $5, 'sub_old', now() - interval '90 days')
     returning id`,
    [
      gocNumber,
      EMAIL,
      verificationStatus,
      subscriptionStatus,
      stripeCustomerId,
    ],
  )
  return rows[0].id
}

async function readRows() {
  const { rows } = await db.query<{
    id: string
    bio: string | null
    subscription_status: string
    stripe_customer_id: string | null
    stripe_subscription_id: string | null
    recently_verified: boolean
  }>(
    `select id, bio, subscription_status, stripe_customer_id,
            stripe_subscription_id,
            last_verified_at > now() - interval '1 minute' as recently_verified
       from public.practitioners where email = $1`,
    [EMAIL],
  )
  return rows
}

describe('startSubscriptionImpl (real Stripe path)', () => {
  // Issue #91, end to end: leave the payment page, find signup closed to an
  // anonymous retry, then pay from the signed-in account.
  it('lets a Practitioner who left Checkout pay on the same row and Customer', async () => {
    const signup = {
      fullName: 'Returning Optician',
      professionCode: 'optician',
      gocNumber: GOC_NUMBER,
      email: EMAIL,
    } as const
    await startCheckoutImpl(signup)
    const [before] = await readRows()
    expect(before.subscription_status).toBe('incomplete')

    expect(await startCheckoutImpl(signup)).toEqual({ kind: 'email-taken' })
    expect(
      await startCheckoutImpl({ ...signup, email: 'other@example.co.uk' }),
    ).toEqual({ kind: 'goc-number-taken' })

    expect(await startSubscriptionImpl(EMAIL)).toEqual({
      kind: 'ok',
      url: NEW_SESSION_URL,
    })
    expect(customersCreate).toHaveBeenCalledTimes(1)
    expect(sessionsCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        customer: 'cus_new',
        client_reference_id: before.id,
      }),
    )
    const after = await readRows()
    expect(after).toHaveLength(1)
    expect(after[0].id).toBe(before.id)
  })

  it('starts a new subscription for one that ended, keeping the listing', async () => {
    const id = await seed()

    expect(await startSubscriptionImpl(EMAIL)).toEqual({
      kind: 'ok',
      url: NEW_SESSION_URL,
    })

    expect(customersCreate).not.toHaveBeenCalled()
    expect(sessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_existing' }),
    )
    expect(await readRows()).toEqual([
      {
        id,
        bio: 'Kept bio',
        // The webhook is what moves this, once Stripe has been paid.
        subscription_status: 'canceled',
        stripe_customer_id: 'cus_existing',
        stripe_subscription_id: 'sub_old',
        recently_verified: true,
      },
    ])
  })

  // Manual Re-verification leaves a Practitioner verified with no Customer.
  it('creates and stores a Customer when there is none', async () => {
    const id = await seed({
      subscriptionStatus: 'incomplete',
      stripeCustomerId: null,
    })

    await startSubscriptionImpl(EMAIL)

    expect(customersCreate).toHaveBeenCalledWith(
      {
        email: EMAIL,
        name: 'Returning Optician',
        metadata: { goc_number: GOC_NUMBER },
      },
      { idempotencyKey: `practitioner-customer-${id}` },
    )
    expect(sessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_new' }),
    )
    expect((await readRows())[0].stripe_customer_id).toBe('cus_new')
  })

  it('goes back to a Checkout page that is still open, so there is only one to pay', async () => {
    await seed({ subscriptionStatus: 'incomplete' })
    sessionsList.mockResolvedValue({
      data: [{ url: 'https://checkout.stripe.test/open' }],
    })

    expect(await startSubscriptionImpl(EMAIL)).toEqual({
      kind: 'ok',
      url: 'https://checkout.stripe.test/open',
    })
    expect(sessionsList).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_existing', status: 'open' }),
    )
    expect(sessionsCreate).not.toHaveBeenCalled()
  })

  // The webhook is late, or was lost: Stripe has been paid, the row says not.
  it.each(['active', 'past_due'])(
    'takes up the %s subscription Stripe already has instead of selling a second',
    async (status) => {
      await seed({ subscriptionStatus: 'incomplete' })
      subscriptionsList.mockResolvedValue({
        data: [
          {
            id: 'sub_expired',
            customer: 'cus_existing',
            status: 'incomplete_expired',
          },
          { id: 'sub_held', customer: 'cus_existing', status },
        ],
      })

      expect(await startSubscriptionImpl(EMAIL)).toEqual({
        kind: 'ok',
        url: '/dashboard',
      })
      // Without the Customer, Stripe answers with everybody's subscriptions.
      expect(subscriptionsList).toHaveBeenCalledWith({
        customer: 'cus_existing',
      })
      expect(sessionsCreate).not.toHaveBeenCalled()
      expect((await readRows())[0]).toMatchObject({
        subscription_status: status,
        stripe_subscription_id: 'sub_held',
      })
    },
  )

  it.each([
    ['not-found', '99-000002'],
    ['error', '99-000004'],
  ])(
    'takes no payment when the register check is %s',
    async (result, gocNumber) => {
      const id = await seed({ gocNumber })
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      expect(await startSubscriptionImpl(EMAIL)).toEqual({
        kind: 'not-verified',
      })
      // The stale alert skips hidden Practitioners, so this line is the only
      // way the operator hears about it.
      expect(log).toHaveBeenCalledWith(
        '[start-subscription] refused',
        JSON.stringify({ practitionerId: id, result }),
      )
      expect(sessionsCreate).not.toHaveBeenCalled()
      expect((await readRows())[0].recently_verified).toBe(false)
    },
  )

  // ADR-0032: the 24h cache may repeat an answer, but not a failure to get one.
  it('asks the register again when the last check never got an answer', async () => {
    const id = await seed()
    await db.query(
      `insert into public.verifications (goc_number, status, result)
       values ($1, 'pending', $2::jsonb)`,
      [
        GOC_NUMBER,
        JSON.stringify({
          kind: 'error',
          registrationNumber: GOC_NUMBER,
          reason: 'timed out',
        }),
      ],
    )

    expect(await startSubscriptionImpl(EMAIL)).toEqual({
      kind: 'ok',
      url: NEW_SESSION_URL,
    })
    // Both checks end up on this Practitioner's audit trail.
    const { rows } = await db.query<{ status: string }>(
      `select status from public.verifications
        where practitioner_id = $1 order by scraped_at`,
      [id],
    )
    expect(rows).toEqual([{ status: 'pending' }, { status: 'verified' }])
  })

  it.each([
    { verificationStatus: 'revoked', subscriptionStatus: 'canceled' },
    { verificationStatus: 'pending', subscriptionStatus: 'incomplete' },
    { verificationStatus: 'verified', subscriptionStatus: 'active' },
    { verificationStatus: 'verified', subscriptionStatus: 'unpaid' },
  ])(
    'starts nothing for $verificationStatus + $subscriptionStatus',
    async (statuses) => {
      await seed(statuses)

      expect(await startSubscriptionImpl(EMAIL)).toEqual({
        kind: 'ok',
        url: '/dashboard',
      })
      expect(stripeModule.getStripe).not.toHaveBeenCalled()
      expect((await readRows())[0].subscription_status).toBe(
        statuses.subscriptionStatus,
      )
    },
  )

  it('returns null when no Practitioner has that email', async () => {
    expect(await startSubscriptionImpl('nobody@example.co.uk')).toBeNull()
  })
})
