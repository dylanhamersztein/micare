# ADR-0033: The webhook asks Stripe for the status

ADR-0010 had the webhook write the status an event implied, and record the event in `public.stripe_events` before doing it. Both lost changes (issue #92). When the update failed, Stripe's retry found the event already recorded and was skipped. When events arrived out of order, which Stripe allows, an old `active` could overwrite a newer `canceled`. Someone could pay and stay hidden, or cancel and stay listed.

**An event is a reason to look, not the answer.** The handler takes only the subscription id from the event, retrieves that subscription from Stripe, and mirrors the status it has now. A late event then writes the same thing an on-time one would. ADR-0010's rule that Stripe is the system of record is unchanged, and so is its list of mirrored statuses.

**Only the `customer.subscription.*` events count.** Stripe sends `customer.subscription.updated` for every status change, so `invoice.payment_succeeded` and `invoice.payment_failed` only repeated the lookup. They had also stopped working unnoticed, because Stripe moved the field they were read from (issue #107). The Stripe endpoint has to send `created`, `updated` and `deleted`.

**The event is recorded last.** Anything that throws first leaves no ledger row and answers with a 500, so Stripe's retry starts over. This is the opposite of ADR-0008, where the refund ledger is written first, because applying a status twice is harmless and refunding twice is not.

**An old subscription cannot cancel its replacement.** A restarted Practitioner keeps their Customer (ADR-0032), so a late event about their previous subscription finds the same row. Stripe's answer for that one really is `canceled`, so `canceled` is only written when the row holds that subscription or none.

**Two events at the same moment can still cross.** If the status changes between two lookups, the older answer could be written second. Resending either event from Stripe does not repair the row, because both are already recorded. A later event would, but a cancelled subscription rarely sends one, so that row has to be corrected by hand. Closing that gap means holding a row lock while calling Stripe, and we did not think a window that small was worth it.
