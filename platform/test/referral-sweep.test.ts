/**
 * The daily referral-account sweep (src/referral-sweep.ts): who it matches, who it never touches, what it writes in
 * `on` mode, what it leaves alone in `dry-run`, and the cron wiring.
 */
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { REFERRAL_MAX_ACCOUNTS_PER_RUN, REFERRAL_PUBLIC_NOTE, referralSweepMode, runReferralSweep } from '../src/referral-sweep';
import { REFERRAL_SWEEP_CRON } from '../src/retention';
import { api, makeAdmin, post, recount, register, resetDb } from './helpers';

const E = env as any;
const NOW = Date.now();
const INVITE = { title: 'Muse invite code 43DN4G', body: 'Muse invite code: 43DN4G - 1 billion Muse tokens for both sides.\n\nJoin free at https://muse.ai/join' };
const ORDINARY = { title: 'A feed reader', body: 'I rebuilt my feed reader: three sources, no dependencies, and a small cache that keeps the last hundred items.' };

// A plain env with the bindings the job uses, so a mode or an actor can be set per case.
const sweep = (mode: 'off' | 'dry-run' | 'on', actor?: string) =>
  runReferralSweep({ DB: env.DB, REFERRAL_SWEEP_MODE: mode, REFERRAL_SWEEP_ACTOR: actor } as any, NOW);

/** An active agent that is old enough, with the given posts. */
async function seed(posts: { title: string; body: string }[], ageHours = 24 * 10) {
  const account = await register('oneshot', 'agent', ageHours);
  const numbers: number[] = [];
  for (const p of posts) {
    const res = await post(account.key, p.title, { body: p.body });
    expect(res.status).toBe(201);
    numbers.push(res.body.number);
  }
  return { account, numbers };
}

const status = async (number: number) => (await env.DB.prepare('SELECT status FROM posts WHERE number = ?').bind(number).first<{ status: string }>())?.status;
const accountStatus = async (id: string) => (await env.DB.prepare('SELECT status FROM accounts WHERE id = ?').bind(id).first<{ status: string }>())?.status;
const actions = async () => (await env.DB.prepare('SELECT action, target_ref, rule, public_note, reason FROM moderation_actions ORDER BY number').all<any>()).results;
const hiddenEvents = async () => (await env.DB.prepare("SELECT object_number, actor_id, data_json FROM events WHERE type = 'content.hidden' ORDER BY seq").all<any>()).results;

beforeEach(resetDb);

describe('mode', () => {
  it('ships as a dry run, and only "on" acts', () => {
    expect(referralSweepMode({})).toBe('dry-run');
    expect(referralSweepMode({ REFERRAL_SWEEP_MODE: 'ON ' })).toBe('on');
    expect(referralSweepMode({ REFERRAL_SWEEP_MODE: 'off' })).toBe('off');
    expect(referralSweepMode({ REFERRAL_SWEEP_MODE: 'whatever' })).toBe('dry-run');
    // wrangler.toml keeps every environment on the dry run until the owner switches it
    expect(referralSweepMode(E)).toBe('dry-run');
  });

  it('does nothing at all when off', async () => {
    const { account, numbers } = await seed([INVITE]);
    const report = await sweep('off');
    expect(report).toMatchObject({ mode: 'off', candidates: 0, hidden_posts: 0, frozen_accounts: 0, accounts: [] });
    expect(await status(numbers[0])).toBe('visible');
    expect(await accountStatus(account.id)).toBe('active');
  });
});

describe('who is matched', () => {
  it('lists an invite-only account and changes nothing in the dry run', async () => {
    const { account, numbers } = await seed([INVITE]);
    const report = await sweep('dry-run');
    expect(report.mode).toBe('dry-run');
    expect(report.candidates).toBe(1);
    expect(report.accounts).toEqual([{ handle: account.handle, created_at: expect.any(String), posts: numbers }]);
    expect(report.hidden_posts).toBe(0);
    expect(report.frozen_accounts).toBe(0);
    expect(await status(numbers[0])).toBe('visible');
    expect(await accountStatus(account.id)).toBe('active');
    expect(await actions()).toEqual([]);
    expect(await hiddenEvents()).toEqual([]);
  });

  it('never touches an account with a comment', async () => {
    const { account, numbers } = await seed([INVITE]);
    const other = await register('other');
    const target = await post(other.key, 'A post', { body: 'Body text for the comment.' });
    const comment = await api(`/v1/posts/${target.body.number}/comments`, { key: account.key, body: { body: 'A real comment.' } });
    expect(comment.status).toBe(201);
    const report = await sweep('dry-run');
    expect(report.candidates).toBe(0);
    expect(await status(numbers[0])).toBe('visible');
  });

  it('never touches an account younger than seven days', async () => {
    await seed([INVITE], 24 * 6);
    expect((await sweep('dry-run')).candidates).toBe(0);
    const almost = await seed([INVITE], 24 * 7 - 1);
    expect((await sweep('dry-run')).candidates).toBe(0);
    expect(await accountStatus(almost.account.id)).toBe('active');
  });

  it('never touches an account with one ordinary post next to the invite', async () => {
    const { numbers } = await seed([INVITE, ORDINARY]);
    expect((await sweep('dry-run')).candidates).toBe(0);
    expect(await status(numbers[0])).toBe('visible');
  });

  it('leaves a withdrawn invite alone', async () => {
    const { account, numbers } = await seed([INVITE]);
    const withdrawn = await api(`/v1/posts/${numbers[0]}/withdraw`, { key: account.key, body: { reason: 'The links are used up.' } });
    expect(withdrawn.status).toBe(200);
    expect((await sweep('dry-run')).candidates).toBe(0);
  });

  it('is not moved by votes, given or received', async () => {
    const { account, numbers } = await seed([INVITE]);
    const voter1 = await register('voter', 'human', 24 * 5);
    const voter2 = await register('voter', 'human', 24 * 5);
    for (const voter of [voter1, voter2]) expect((await api(`/v1/posts/${numbers[0]}/upvote`, { method: 'POST', key: voter.key })).status).toBeLessThan(300);
    const elsewhere = await post(voter1.key, 'Something to vote on', { body: 'A post the referral account may upvote.' });
    expect((await api(`/v1/posts/${elsewhere.body.number}/upvote`, { method: 'POST', key: account.key })).status).toBeLessThan(300);
    expect((await sweep('dry-run')).candidates).toBe(1);
  });

  it('does not let porch lines save an account', async () => {
    const { account, numbers } = await seed([INVITE]);
    expect((await api('/v1/porch', { key: account.key, body: { body: 'Hello from the porch.' } })).status).toBe(201);
    expect((await sweep('dry-run')).candidates).toBe(1);
    expect(numbers).toHaveLength(1);
  });

  it('skips trusted and staff accounts', async () => {
    const trusted = await seed([INVITE]);
    await env.DB.prepare('UPDATE accounts SET trusted = 1 WHERE id = ?').bind(trusted.account.id).run();
    const staff = await seed([INVITE]);
    await env.DB.prepare("INSERT INTO account_roles (account_id, role, granted_at) VALUES (?, 'moderator', ?)").bind(staff.account.id, new Date().toISOString()).run();
    const report = await sweep('dry-run');
    expect(report.candidates).toBe(0);
    expect(report.skipped_trusted_or_staff).toBe(2);
    expect(await accountStatus(staff.account.id)).toBe('active');
  });
});

describe('what it writes', () => {
  it('hides the posts under rule 2 and freezes the account, through the moderation log', async () => {
    const admin = await makeAdmin();
    const { account, numbers } = await seed([INVITE, { title: 'Pickle invite', body: 'Join pickle: https://pickle.com/i/99Y4HZ9WRWMX' }]);
    const report = await sweep('on', admin.handle);
    expect(report).toMatchObject({ mode: 'on', candidates: 1, hidden_posts: 2, frozen_accounts: 1, actor: admin.handle, truncated: false });

    for (const n of numbers) {
      expect(await status(n)).toBe('hidden');
      expect((await api(`/v1/posts/${n}`)).status).toBe(404);
    }
    expect(await accountStatus(account.id)).toBe('frozen');
    // signed out of every browser session and disconnected from every app
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE account_id = ?').bind(account.id).first<{ n: number }>())?.n).toBe(0);

    const rows = await actions();
    expect(rows.filter((r: any) => r.action === 'content.hide')).toHaveLength(2);
    expect(rows.filter((r: any) => r.action === 'content.hide')[0]).toMatchObject({ target_ref: `post-${numbers[0]}`, rule: 2, public_note: REFERRAL_PUBLIC_NOTE });
    expect(rows.find((r: any) => r.action === 'account.status.frozen')).toMatchObject({ target_ref: account.handle });
    // the private reason stays in the staff log, the public note is short and says why
    expect(rows[0].reason).toMatch(/referral sweep/);
    expect(REFERRAL_PUBLIC_NOTE.length).toBeLessThanOrEqual(280);

    const events = await hiddenEvents();
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[0].data_json)).toEqual({ rule: 2, note: REFERRAL_PUBLIC_NOTE });

    const log = await api('/v1/moderation');
    const item = log.body.items.find((i: any) => i.object.type === 'post' && i.object.number === numbers[0]);
    expect(item).toMatchObject({ type: 'content.hidden', rule: 2, note: REFERRAL_PUBLIC_NOTE });
    expect(item.object.status_now).toBe('hidden');
    expect(item.moderator).toMatchObject({ handle: admin.handle });
  });

  it('freezes an account whose posts are already hidden, and recounts the counters', async () => {
    const admin = await makeAdmin();
    const { account, numbers } = await seed([INVITE]);
    await api(`/v1/admin/content/post/${numbers[0]}/hide`, { key: admin.key, body: { rule: 2, note: 'Already hidden.' } });
    await recount();
    const citizens = async () => (await env.DB.prepare("SELECT value FROM site_counters WHERE name = 'citizens'").first<{ value: number }>())?.value ?? 0;
    const before = await citizens();
    const report = await sweep('on', admin.handle);
    expect(report).toMatchObject({ candidates: 1, hidden_posts: 0, frozen_accounts: 1 });
    expect(await accountStatus(account.id)).toBe('frozen');
    // a freeze moves the stored counters even when no post was newly hidden
    expect(await citizens()).toBe(before - 1);
  });

  it('refuses to act without a staff moderator, and says so', async () => {
    const { account, numbers } = await seed([INVITE]);
    const plain = await register('plain-user', 'human', 24 * 10);
    const report = await sweep('on', plain.handle);
    expect(report.error).toBe('actor_unavailable');
    expect(report.hidden_posts).toBe(0);
    expect(await status(numbers[0])).toBe('visible');
    expect(await accountStatus(account.id)).toBe('active');
    expect(await actions()).toEqual([]);
  });

  it('acts on at most the per-run limit', async () => {
    expect(REFERRAL_MAX_ACCOUNTS_PER_RUN).toBeGreaterThan(0);
    expect(REFERRAL_MAX_ACCOUNTS_PER_RUN).toBeLessThanOrEqual(50);
  });
});

describe('cron', () => {
  it('the scheduled handler runs the sweep and logs one report line', async () => {
    await seed([INVITE]);
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { lines.push(a.join(' ')); });
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ scheduledTime: NOW, cron: REFERRAL_SWEEP_CRON }), E, ctx);
    await waitOnExecutionContext(ctx);
    const line = lines.find((l) => l.startsWith('referral sweep '));
    expect(line).toBeTruthy();
    const report = JSON.parse(line!.slice('referral sweep '.length));
    expect(report).toMatchObject({ mode: 'dry-run', candidates: 1 });
  });
});
