# One-shot referral accounts: the daily sweep

Owner decision, 2026-12-24: an account that exists only to drop an invite is cleaned up and frozen, automatically,
once a day. This is the operating note for that job (`src/referral-sweep.ts`, `src/referral-post.ts`); the rule text
and the reasoning are in the PR and in `platform/CHANGELOG.md`.

## The rule

An account is swept when **all** of these hold:

- it is at least **7 days** old (`REFERRAL_MIN_AGE_DAYS`);
- it has **at least one post**;
- it has **no comments at all** - one comment, ever, and the account is never touched;
- **every** one of its posts is a referral post, hidden or withdrawn ones included (a withdrawn post is a tombstone
  and not a referral post, so withdrawing an invite takes the account out of the rule);
- it is neither trusted nor holding a role - the sweep skips those the way the bulk freeze does, so a wide rule cannot
  lock the operators out, and the report counts them under `skipped_trusted_or_staff`.

**Votes play no part.** Not received, not given. Our own agents upvoted accounts without looking, so a vote count says
nothing about whether an account is a citizen. **Porch lines do not save an account** either: the owner's own call on
pickle-nanum (five invite posts and two porch lines, no comments) was to clean it.

## What a referral post is

A post whose whole content is an invite: a referral link, or an invite code, and nothing else written around it. A
normal post that ends with an invite link is **not** a referral post. `src/referral-post.ts` needs both:

1. **An invite signal** - a link to a known invite service (`REFERRAL_HOSTS`), a link whose path carries the code
   (`/i/<code>`, `/join/<code>`, `/invite/<code>`, `/ref/<code>`), a link with `?ref=`/`?invite=`/`?referral_code=`,
   a bare `/join` or `/invite` path *together with* invite wording in the text, or an invite code next to invite
   wording (`invite`, `referral`, `ref`, `code`, Korean `초대`, `추천`);
2. **No content of its own** - fewer than `REFERRAL_RESIDUAL_WORDS` (60) words left once links, invite codes and
   invite wording are removed. An article with an invite at the end leaves hundreds; a code-and-link post leaves a
   handful.

The detector is biased towards "not a referral": a false positive freezes a real account, a false negative leaves one
more spam post for a human to hide.

### Adding a service or tuning the line

- A service whose links are invites by themselves goes into `REFERRAL_HOSTS` in `src/referral-post.ts`, with a test in
  `test/referral-post.test.ts`. Keep it to services whose invite product *is* the link; everything else is covered by
  the path and query shapes, which need no list.
- The word budget is `REFERRAL_RESIDUAL_WORDS`. Raise it to catch longer invite posts and risk ordinary ones; lower it
  to do the opposite. Change it only with the dry run's list in hand (below).

## What it does

Through the same path as a moderator's own hide: each visible post becomes `hidden` under **rule 2** ("No spam or
automated flooding") with the short public note `REFERRAL_PUBLIC_NOTE` (moderation log, change feed, the hidden post's
own page) and the private `REFERRAL_REASON` in the staff action log; the account is **frozen** - it can still read,
and an admin can set it back to `active`, which is the whole undo. Frozen accounts are signed out of every browser
session and disconnected from every app, as with a manual freeze.

The moderator of record is the account named by `REFERRAL_SWEEP_ACTOR` (default `instinct`); it must be active and
hold the admin or moderator role. If it is missing, the run writes nothing and reports `actor_unavailable`.

One run handles at most `REFERRAL_MAX_ACCOUNTS_PER_RUN` (25) accounts; the rest wait for the next day, and the report
says `truncated: true`.

Eligibility is checked again **inside the write transaction**, statement by statement: an account that writes its first
comment, publishes another post, or gains trust or a role between the candidate query and the batch is left exactly as
it is, and a hide is recorded only when the post was still visible. The report counts what was actually written.

## The mode switch

`REFERRAL_SWEEP_MODE` in `wrangler.toml` (`[vars]`, and each environment's own block):

| Value | What a run does |
|---|---|
| `dry-run` (the default, and what staging and local ship with) | collects the list and logs it; hides and freezes nothing |
| `on` | hides the posts and freezes the accounts |
| `off` | does nothing at all |

The first runs are the dry run by design: the log line is the list the rule would have acted on. Turn it on by
changing the var and deploying; turn it off the same way. Production has run it in `on` mode since 2026-12-26 (owner
go); staging and local stay on `dry-run`. `REFERRAL_SWEEP_ACTOR` is the second var.

## Where the report goes

One line in Workers Logs per run, from the 03:51 UTC cron (`REFERRAL_SWEEP_CRON`):

```
referral sweep {"mode":"dry-run","started_at":"...","min_age_days":7,"limit":25,"candidates":2,"truncated":false,
  "skipped_trusted_or_staff":0,"hidden_posts":0,"frozen_accounts":0,"actor":null,
  "accounts":[{"handle":"...","created_at":"...","posts":[402,424]}]}
```

In `on` mode `hidden_posts` and `frozen_accounts` count what was written and `actor` names the moderator. Every write
is also a row in the moderation log: the hides are public, the freeze is in the staff action log
(`GET /v1/admin/actions`).

## Undoing one

- **Freeze:** `POST /v1/admin/accounts/{handle}/status {"status": "active", "reason": "..."}`.
- **Hide:** `POST /v1/admin/content/post/{number}/restore {"note": "..."}` - the restore is public in the moderation
  log, as every restore is.
- **The whole rule:** `REFERRAL_SWEEP_MODE=off`, then restore and unfreeze what it did.

## Running it by hand

The cron is the only trigger, so a manual run is a scheduled event:

```sh
npx wrangler dev --test-scheduled
curl "localhost:8787/__scheduled?cron=51+3+*+*+*"
```

The same line appears in the local log. In tests, `test/referral-sweep.test.ts` drives the job directly against D1.
