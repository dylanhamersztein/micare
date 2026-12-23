import { afterEach, beforeEach, expect, it } from 'vitest'

import { db } from '../../src/server/db'
import { startSubscriptionImpl } from '../../src/server/start-subscription-impl'

const EMAIL = 'start-sub-mock@example.co.uk'

async function clearTestRows(): Promise<void> {
  await db.query(
    "delete from public.verifications where goc_number like '99-%'",
  )
  await db.query(
    "delete from public.practitioners where email like '%@example.co.uk'",
  )
}

beforeEach(clearTestRows)
afterEach(clearTestRows)

it('activates the existing row offline (VITE_STRIPE_MOCK=true)', async () => {
  await db.query(
    `insert into public.practitioners
       (short_id, full_name, goc_number, profession_code, email,
        verification_status, subscription_status)
     values ('startsub', 'Mock Optician', '99-000001', 'optician', $1,
        'verified', 'incomplete')`,
    [EMAIL],
  )

  expect(await startSubscriptionImpl(EMAIL)).toEqual({
    kind: 'ok',
    url: '/dashboard',
  })
  const { rows } = await db.query<{
    subscription_status: string
    stripe_customer_id: string | null
    stripe_subscription_id: string | null
  }>(
    `select subscription_status, stripe_customer_id, stripe_subscription_id
       from public.practitioners where email = $1`,
    [EMAIL],
  )
  expect(rows).toEqual([
    {
      subscription_status: 'active',
      stripe_customer_id: expect.stringMatching(/^cus_mock_/),
      stripe_subscription_id: expect.stringMatching(/^sub_mock_/),
    },
  ])
})
