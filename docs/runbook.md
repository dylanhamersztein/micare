# Runbook

So far this covers one thing: the rate limit on the public forms. Issue #40 adds the rest of the go-live steps.

## Rate limit on the public forms

Signup, Notify-Me and sign-in need no session, and each use costs something: a lookup on the GOC register or an email. One rule in Vercel's firewall limits them. **The rule lives only in the Vercel dashboard.** `vercel.json` cannot hold a rate limit, so nothing in this repo creates it or notices if it is gone.

**Status:** not created yet. Replace this line with the date once it is published and tested.

### The rule

| Setting      | Value                                                                                  |
| ------------ | -------------------------------------------------------------------------------------- |
| Name         | `Limit public forms`                                                                   |
| If           | Method **equals** `POST` **and** Request Path **does not equal** `/api/stripe/webhook` |
| Then         | Rate Limit, Fixed Window                                                               |
| Time window  | 600 seconds                                                                            |
| Requests     | 20                                                                                     |
| Counting key | IP address                                                                             |
| Action       | Too Many Requests (429)                                                                |

- **It covers every POST, not only the three forms.** A form posts to `/_serverFn/<hash>`, and the hash changes when its file or function is renamed. The app also accepts other spellings of that path, such as `/%5FserverFn/`, and Vercel does not say whether a rule sees them as the same. So do not match on the form paths: a rule that does can stop working without a sign. The cost is that checkout, profile saves, photo uploads, sign-out and the operator's verify route draw on the same 20.
- **Stripe's webhook is left out** because Stripe sends many events from a few IPs, and a blocked one arrives late. A new webhook from another service needs the same exception.
- **People behind one IP share the 20**, such as a Practice on one connection. If real users are blocked, raise the number.
- **Vercel counts per region.** Someone sending through several regions gets 20 in each.
- **It slows down filling one inbox but does not stop it.** Notify-Me sends an email for each repeat of an unconfirmed address, so one IP can still send 20 every 10 minutes, or 2,880 a day. Stopping that needs a limit per email address, in code.
- **It does not protect the sign-in emails.** Supabase sends 2 an hour for the whole project, or 30 once custom SMTP is connected, and one IP can ask for 120 an hour. So one script could stop everyone from signing in. Connect custom SMTP in Supabase and raise its hourly email limit well above 120.
- **Keep the action at 429.** The app turns a 429 into "Too many requests" (`src/too-many-requests.ts`). It does not recognise a deny or a challenge.
- **Keep the window and the message together.** The message says to wait 10 minutes.

### Create it

1. In the Vercel project, open **Firewall**, then **Configure**, then **New Rule**.
2. Enter the settings above and save the rule.
3. Select **Review Changes**, then **Publish**. It applies at once, without a deploy.

### Test it

This sends 21 requests to a function that does not exist, so no form runs. It uses up your own IP's allowance for 10 minutes.

```bash
for i in $(seq 21); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://<production domain>/_serverFn/limit-check"
done
```

The last line should be `429`, and none of the others. Then submit the sign-in form from the same connection. It should say "Too many requests from your connection", and no email should arrive.
