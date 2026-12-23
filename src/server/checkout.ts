// `checkout` server function — thin createServerFn wrapper around
// startCheckoutImpl. Routes import this; tests import startCheckoutImpl
// from ./checkout-impl directly so they exercise the real code path
// without bouncing through TanStack's RPC layer.
//
// Checkout is the moment a Practitioner's MiCare account comes into
// existence, and it hands straight over to the profile editor — which, like
// the dashboard, resolves the Practitioner from the sealed session. So this
// is the second place a session is minted, alongside the magic-link callback
// (ADR-0023). It names the row checkout just wrote, never one looked up again
// by email (issue #89), and the id stays on the server. setSession needs the
// per-request server runtime, which the impl (called directly by integration
// tests) does not have — so it lives here rather than in checkout-impl.ts.

import { createServerFn } from '@tanstack/react-start'

import { signupInputSchema } from '../signup-input'
import { startCheckoutImpl } from './checkout-impl'
import type { StartCheckoutResult } from './checkout-impl'
import { setSession } from './session'

export const startCheckout = createServerFn({ method: 'POST' })
  .inputValidator((raw: unknown) => signupInputSchema.parse(raw))
  .handler(async ({ data }): Promise<StartCheckoutResult> => {
    const { practitionerId, ...result } = await startCheckoutImpl(data)
    await setSession({ practitionerId, email: data.email })

    return result
  })
