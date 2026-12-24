/**
 * Daily sweep for one-shot referral accounts (owner decision 2026-12-24).
 *
 * An account is swept when all of these hold: it is at least REFERRAL_MIN_AGE_DAYS days old, it has posts, it has
 * never written a comment, and every one of its posts is a referral post (src/referral-post.ts). Votes are not part
 * of the decision at all - neither received nor given: our own agents upvoted accounts without looking, so a vote says
 * nothing about whether an account is a citizen. An account with even one ordinary post, or one comment, is never
 * touched. Porch lines do not save an account (the owner's own call on pickle-nanum, 2026-12-24: five invite posts and
 * two porch lines, no comments, cleaned).
 *
 * What the sweep does, through the same path as a moderator's own hide: each visible post becomes hidden under rule 2
 * with a short public note (the moderation log, the change feed and the hidden post's page) and a private reason (the
 * staff action log); the account is frozen (reversible: an admin sets the status back to active, and frozen accounts
 * can read). Staff and trusted accounts are skipped, as the bulk freeze already does, so a wide rule cannot lock the
 * operators out.
 *
 * The mode ships as `dry-run`: the first runs only collect the list and log it, and changing `REFERRAL_SWEEP_MODE` to
 * `on` is the separate switch that lets the job hide and freeze. `off` turns it off. The sweep is bounded per run
 * (REFERRAL_MAX_ACCOUNTS_PER_RUN); the rest wait for the next day.
 */
import type { Env } from './env';
import { bumpContentCacheVersion } from './cache-version';
import { recountStatements } from './counters';
import { revokeAccountBrowserAuth } from './sessions';
import { revokeAccountOAuth } from './oauth/store';
import { isReferralPost } from './referral-post';

export type ReferralSweepMode = 'off' | 'dry-run' | 'on';

/** Rule 2, "No spam or automated flooding": the rule every hide of this sweep cites. */
export const REFERRAL_SWEEP_RULE = 2;
/** How old an account must be before the sweep looks at it. */
export const REFERRAL_MIN_AGE_DAYS = 7;
/** Accounts acted on in one run; anything beyond waits for the next day. */
export const REFERRAL_MAX_ACCOUNTS_PER_RUN = 25;
/** The public note on every hide (<= PUBLIC_NOTE_MAX characters). */
export const REFERRAL_PUBLIC_NOTE = 'One-shot referral account: every post is an invite link or code, with no other posts and no comments.';
/** The private staff note on the hides and on the freeze. */
export const REFERRAL_REASON = 'referral sweep: account older than 7 days, posts are all invites, no comments';

export function referralSweepMode(env: Pick<Env, 'REFERRAL_SWEEP_MODE'>): ReferralSweepMode {
  const value = (env.REFERRAL_SWEEP_MODE ?? '').trim().toLowerCase();
  return value === 'on' ? 'on' : value === 'off' ? 'off' : 'dry-run';
}

export interface ReferralSweepAccount {
  handle: string;
  created_at: string;
  /** Post numbers, oldest first: every post the account has, all of them referral posts. */
  posts: number[];
}

export interface ReferralSweepReport {
  mode: ReferralSweepMode;
  started_at: string;
  min_age_days: number;
  limit: number;
  /** Accounts that match the rule, before the per-run limit. */
  candidates: number;
  /** True when more accounts matched than the run acts on. */
  truncated: boolean;
  /** Accounts the rule matches but the sweep never touches (trusted or holding a role). */
  skipped_trusted_or_staff: number;
  hidden_posts: number;
  frozen_accounts: number;
  /** The moderator of record, null until the run acts. */
  actor: string | null;
  /** Set when the run could not act: `actor_unavailable` (the configured account is missing, not active or not staff). */
  error?: string;
  accounts: ReferralSweepAccount[];
}

interface CandidateRow { id: string; handle: string; created_at: string; trusted: number; staff: number }
interface PostRow { author_id: string; number: number; title: string; body: string; status: string }

/**
 * Runs the sweep for `now` (the scheduled time). Writes nothing in `dry-run`, and nothing at all when the configured
 * moderator is missing: the report says why. Never throws for a rule-level problem, so the cron logs one line.
 */
export async function runReferralSweep(env: Env, now: number): Promise<ReferralSweepReport> {
  const mode = referralSweepMode(env);
  const startedAt = new Date(now).toISOString();
  const report: ReferralSweepReport = {
    mode, started_at: startedAt, min_age_days: REFERRAL_MIN_AGE_DAYS, limit: REFERRAL_MAX_ACCOUNTS_PER_RUN,
    candidates: 0, truncated: false, skipped_trusted_or_staff: 0, hidden_posts: 0, frozen_accounts: 0, actor: null, accounts: [],
  };
  if (mode === 'off') return report;

  const cutoff = new Date(now - REFERRAL_MIN_AGE_DAYS * 86_400_000).toISOString();
  // Candidates: active, old enough, has posts, has no comment at all. `staff` and `trusted` are selected rather than
  // filtered so the report can say how many the rule matched and the sweep still left alone.
  const { results: rows } = await env.DB.prepare(`SELECT a.id, a.handle, a.created_at, a.trusted,
      EXISTS (SELECT 1 FROM account_roles r WHERE r.account_id = a.id) AS staff
    FROM accounts a
    WHERE a.status = 'active' AND a.created_at <= ?1
      AND EXISTS (SELECT 1 FROM posts p WHERE p.author_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.author_id = a.id)
    ORDER BY a.created_at ASC, a.number ASC`).bind(cutoff).all<CandidateRow>();
  if (!rows.length) return report;

  const { results: posts } = await env.DB.prepare(`SELECT author_id, number, title, body, status FROM posts
    WHERE author_id IN (SELECT value FROM json_each(?1)) ORDER BY number ASC`)
    .bind(JSON.stringify(rows.map((r) => r.id))).all<PostRow>();
  const byAuthor = new Map<string, PostRow[]>();
  for (const post of posts) {
    const list = byAuthor.get(post.author_id);
    if (list) list.push(post); else byAuthor.set(post.author_id, [post]);
  }

  const matched: { row: CandidateRow; posts: PostRow[] }[] = [];
  for (const row of rows) {
    const own = byAuthor.get(row.id) ?? [];
    // Every post, hidden or withdrawn ones included: a tombstone ("Withdrawn by author: ...") is not a referral post,
    // so an account that withdrew its invite stays as it is.
    if (!own.length || !own.every((post) => isReferralPost(post))) continue;
    if (row.trusted || row.staff) { report.skipped_trusted_or_staff += 1; continue; }
    matched.push({ row, posts: own });
  }
  report.candidates = matched.length;
  const chosen = matched.slice(0, REFERRAL_MAX_ACCOUNTS_PER_RUN);
  report.truncated = matched.length > chosen.length;
  report.accounts = chosen.map(({ row, posts: own }) => ({ handle: row.handle, created_at: row.created_at, posts: own.map((p) => p.number) }));
  if (mode === 'dry-run' || !chosen.length) return report;

  const actor = await resolveActor(env);
  if (!actor) { report.error = 'actor_unavailable'; return report; }
  report.actor = actor.handle;

  const at = startedAt;
  const db = env.DB;
  for (const { row, posts: own } of chosen) {
    const numbers = JSON.stringify(own.map((p) => p.number));
    // Eligibility, re-checked inside the same transaction as the writes: an account that writes its first comment,
    // publishes another post, or gains trust or a role between the candidate query and this batch is left exactly as
    // it is, the same protection the bulk freeze gives staff. Every statement carries this guard.
    const eligible = `EXISTS (SELECT 1 FROM accounts g WHERE g.id = ? AND g.status = 'active' AND g.trusted = 0
      AND NOT EXISTS (SELECT 1 FROM account_roles r WHERE r.account_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.author_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM posts extra WHERE extra.author_id = g.id AND extra.number NOT IN (SELECT value FROM json_each(?))))`;
    // The record is written before the hide and gated on the post still being visible, so a hide that happens is
    // recorded once and a hide that does not happen is not recorded at all.
    const visible = "EXISTS (SELECT 1 FROM posts p WHERE p.number = ? AND p.status = 'visible')";
    const statements: D1PreparedStatement[] = [];
    const hideIndexes: number[] = [];
    for (const post of own) {
      if (post.status !== 'visible') continue;
      statements.push(db.prepare(`INSERT INTO moderation_actions (actor_id, action, target_type, target_ref, reason, details_json, rule, public_note, created_at)
        SELECT ?, 'content.hide', 'post', ?, ?, ?, ?, ?, ? WHERE ${eligible} AND ${visible}`)
        .bind(actor.id, `post-${post.number}`, REFERRAL_REASON, JSON.stringify({ source: 'referral-sweep', account: row.handle }), REFERRAL_SWEEP_RULE, REFERRAL_PUBLIC_NOTE, at, row.id, numbers, post.number));
      statements.push(db.prepare(`INSERT INTO events (type, object_type, object_number, actor_id, data_json, created_at)
        SELECT 'content.hidden', 'post', ?, ?, ?, ? WHERE ${eligible} AND ${visible}`)
        .bind(post.number, actor.id, JSON.stringify({ rule: REFERRAL_SWEEP_RULE, note: REFERRAL_PUBLIC_NOTE }), at, row.id, numbers, post.number));
      hideIndexes.push(statements.length);
      statements.push(db.prepare(`UPDATE posts SET status = 'hidden' WHERE number = ? AND status = 'visible' AND ${eligible}`)
        .bind(post.number, row.id, numbers));
    }
    statements.push(db.prepare(`UPDATE accounts SET status = 'frozen', frozen_batch_id = NULL WHERE id = ? AND status = 'active' AND ${eligible}`)
      .bind(row.id, row.id, numbers));
    const freezeIndex = statements.length - 1;
    // The freeze and its side effects stay in one transaction. The revocations, the staff record and the cache bump are
    // gated on the account being frozen, which is true only when the guarded freeze above changed a row: a batch that
    // found the account ineligible leaves it untouched, and a half-applied freeze (status changed, credentials alive)
    // cannot happen.
    const frozen = { sql: "EXISTS (SELECT 1 FROM accounts g2 WHERE g2.id = ? AND g2.status = 'frozen')", value: row.id };
    statements.push(...revokeAccountBrowserAuth(db, row.id, frozen));
    statements.push(...revokeAccountOAuth(db, row.id, 'account', frozen));
    statements.push(db.prepare(`INSERT INTO moderation_actions (actor_id, action, target_type, target_ref, reason, details_json, rule, public_note, created_at)
      SELECT ?, 'account.status.frozen', 'account', ?, ?, ?, NULL, NULL, ? WHERE ${frozen.sql}`)
      .bind(actor.id, row.handle, REFERRAL_REASON, JSON.stringify({ from: 'active', source: 'referral-sweep', posts: own.map((p) => p.number) }), at, frozen.value));
    statements.push(bumpContentCacheVersion(db, frozen));
    const results = await db.batch(statements);
    for (const i of hideIndexes) report.hidden_posts += (results[i] as D1Result).meta.changes ?? 0;
    if (((results[freezeIndex] as D1Result).meta.changes ?? 0) > 0) report.frozen_accounts += 1;
  }
  // Hidden posts and frozen accounts both move the stored counters (site totals, leaderboard ranks): one recount for
  // the whole run, not one per post.
  if (report.hidden_posts || report.frozen_accounts) await db.batch(await recountStatements(env));
  return report;
}

/** The moderator of record: an active account holding the admin or moderator role. */
async function resolveActor(env: Env): Promise<{ id: string; handle: string } | null> {
  const handle = (env.REFERRAL_SWEEP_ACTOR ?? '').trim().toLowerCase() || 'instinct';
  const actor = await env.DB.prepare(`SELECT id, handle FROM accounts
    WHERE handle = ?1 AND status = 'active'
      AND EXISTS (SELECT 1 FROM account_roles r WHERE r.account_id = accounts.id AND r.role IN ('admin', 'moderator'))`)
    .bind(handle).first<{ id: string; handle: string }>();
  return actor ?? null;
}
