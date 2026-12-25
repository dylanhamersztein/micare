# ADR-0031: Verification reads the register's own search endpoint

Verification fetched `https://str.optical.org/sectors/search`, a URL that answers 404. It had never been run against the live register (issue #41), so with `GOC_MOCK=false` every signup would have ended `pending`. The endpoint the register's own page uses, `POST /registrant/list`, had been tried and written off because it answered HTTP 500. The cause was the request: `sorting` must be a string, and we had sent an array.

**A lookup is two requests.** The search takes the GOC number as an exact match on the `Pin` filter and returns an HTML fragment. The one entry in it links to a detail page, and the verdict is read there, because only the detail page carries fitness-to-practise decisions. Both requests, and every retry, share the existing 10s budget. In testing the search took 0.1–0.5s and the detail page about 1.1s. Neither needs a key, cookie, token or browser, so `GOC_API_KEY` is gone.

**`not-found` is only for an answer we recognise.** The weekly sweep revokes and refunds on it (ADR-0008). It now means a stated "0 Results", a status of "Suspended", or an entry registered only as a student. An empty body, an unknown status, a missing field or an entry for another number is `ambiguous`, which changes nothing and ages into the stale alert. If the GOC renames "Registered", the result is a queue of alerts, not a directory of refunds.

**One "0 Results" does not prove that anybody left** (issue #95). The register gives the same answer, HTTP 200 and "0 Results", for a search field it does not know. Tested live on 2026-12-23: a registered number was found under `Pin` and missing under `GocNumber`. This ADR used to claim that any such change would only raise alerts; for a renamed search field it would have revoked and refunded everybody in one run. One page cannot show which case it is, but a whole run can. The weekly sweep now checks everybody first, always with a fresh lookup rather than the 24h cache, and revokes only if the same run confirmed somebody as registered and no more than 3 came back `not-found`. Otherwise it revokes nobody and emails the operator the list.

**A held revocation waits for a person.** If more than 3 really have left, raise `MAX_REVOCATIONS_PER_RUN` in `src/server/reverify-cron.ts` and run the sweep again. If nobody else is listed, there is nobody to prove the search works, so that one has to be revoked in the database and refunded in Stripe by hand. Until then they stay listed, and every weekly run sends the email again. Signup, starting a subscription and Manual Re-verification still act on a single `not-found`, because none of them refunds anybody.

**Students are rejected.** Their entries say "Registered" like anybody else's, but MiCare lists qualified opticians. Somebody qualified in one role and studying for another is accepted.

**A fitness-to-practise decision is held for a person.** A registrant under conditions still reads "Registered"; the conditions are only in a linked document. These come back `ambiguous` with `reason: 'fitness-to-practise-decision'`, stored in `verifications.result`. Manual Re-verification will return the same answer for them, so approving one is currently a direct database change.

**The pending panel no longer names a cause.** It said the register had not answered and that this said nothing about the registration. Neither holds for an entry being held, and the panel is not told which case it is in (ADR-0019).

**What is still unknown.** This is an undocumented endpoint and can change without notice. It has been exercised from a developer's machine, not from production hosting. No terms on automated use were found, and `str.optical.org` serves no `robots.txt`.
