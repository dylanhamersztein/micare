-- 0011_practitioners_email_case_insensitive.sql
-- Issue #89: every signed-in read and write resolves the Practitioner with
-- lower(email), but 0001 made the column unique by exact spelling only. Two
-- rows whose emails differed in case were one account to the application.
--
-- This fails if such a pair already exists. That is deliberate: which row
-- keeps the address is an operator's decision, not a migration's.

create unique index practitioners_email_lower_key
  on public.practitioners (lower(email));

-- Anything the exact-spelling constraint would refuse, the index above does.
alter table public.practitioners
  drop constraint practitioners_email_key;
