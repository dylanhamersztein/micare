# ADR-0032: A subscription is restarted from the signed-in dashboard

Leaving Stripe Checkout left a Practitioner `verified` + `incomplete`, and nothing in the app could take their payment after that. Signup refused them, because the account already existed. A Practitioner whose subscription had ended, and one the operator had verified by hand (ADR-0014), were stuck the same way (issue #91). The dashboard now has a "Start subscription" button for a `verified` Practitioner who is `incomplete` or `canceled`.

**It is behind the session, not on the signup form.** A name and a GOC number are both public, so a second signup proves nothing about who is asking. Signup still refuses to touch a `verified` row and says to sign in instead. `/checkout/cancel` links to the dashboard for the same reason.

**It reuses the row and the Stripe Customer.** The webhook finds the Practitioner by `stripe_customer_id`, and the listing comes back because it was never a different one. A Customer is created only when the row has none.

**Stripe is asked before anything is sold.** A late or lost webhook leaves a paid Practitioner looking unpaid, so a subscription Stripe already holds is written onto the row instead of a second one being started. A Checkout page that is still open is returned to rather than duplicated, because both would stay payable.

**The register is checked again first.** The weekly sweep covers visible Practitioners only (ADR-0024), so nobody has looked at this one since they were hidden, and payment would publish them immediately. The check skips the 24h cache on the same terms as the signup retry (ADR-0026): only when the cached result was never an answer. A result that is not a pass takes no payment, changes nothing on the row, and logs `[start-subscription] refused` with the reason. The stale alert skips hidden Practitioners, so that line is how the operator finds one whose name has moved.

**The refund ledger is keyed by subscription.** ADR-0008 keyed `revocation_refunds` on the Practitioner alone, which was enough while one had a single subscription for life. Somebody struck off, reinstated by the operator, restarted and struck off again would have read as a replay, and kept being billed. The key is now the Practitioner and the subscription, so a replay is still a no-op.

**`unpaid` is not included.** Stripe still holds that subscription and its open invoice, so it is settled through "Manage billing".
