-- 0012_revocation_refunds_per_subscription.sql
-- Issue #91 / ADR-0032: a Practitioner can now start a second subscription on
-- the same row. The ledger allowed one entry per Practitioner, ever, so a
-- second strike-off read as a replay and the new subscription kept billing.
-- One entry per subscription keeps a replay a no-op and settles the second.
--
-- Run this together with the deploy: the code before it names the old key in
-- its `on conflict`, and fails without it.

alter table public.revocation_refunds
  add column id uuid not null default gen_random_uuid(),
  add column stripe_subscription_id text;

-- Until now a Practitioner had at most one subscription, so theirs is the one
-- each existing entry settled.
update public.revocation_refunds r
   set stripe_subscription_id = p.stripe_subscription_id
  from public.practitioners p
 where p.id = r.practitioner_id;

-- `nulls not distinct`: a strike-off with no subscription is one entry too.
alter table public.revocation_refunds
  drop constraint revocation_refunds_pkey,
  add primary key (id),
  add constraint revocation_refunds_practitioner_subscription_key
    unique nulls not distinct (practitioner_id, stripe_subscription_id);
