// Starts a subscription for the signed-in Practitioner. It takes no input: who
// is asking comes from the session, never from something the caller typed.

import { createServerFn } from '@tanstack/react-start'

import { readSession } from './session'
import { startSubscriptionImpl } from './start-subscription-impl'
import type { StartSubscriptionResult } from './start-subscription-impl'

export const startSubscription = createServerFn({ method: 'POST' }).handler(
  async (): Promise<StartSubscriptionResult | { kind: 'unauthenticated' }> => {
    const session = await readSession()
    if (!session) return { kind: 'unauthenticated' }

    return (
      (await startSubscriptionImpl(session.email)) ?? {
        kind: 'unauthenticated',
      }
    )
  },
)
