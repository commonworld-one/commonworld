/**
 * The time a 429 gives a caller (#155): `Retry-After` (seconds), `error.retry_after_seconds` and `error.retry_at` (ISO)
 * all name the same instant. The flat error body keeps its old fields. No 503 carries a time: the server does not know
 * when a 503 ends, so none is promised.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enforceCount } from '../src/limits';
import { enforceMinuteRate } from '../src/ratelimit';
import { REFUSALS } from '../src/refusals';
import { api, post, register, resetDb, setSetting } from './helpers';

beforeEach(resetDb);
afterEach(() => vi.useRealTimers());

const secondsUntil = (iso: string, now = Date.now()) => (Date.parse(iso) - now) / 1000;

describe('429 retry timing', () => {
  it('per-minute rate limit: header, seconds and retry_at agree, old fields stay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T10:00:20.000Z'));
    const fake = { limit: async () => ({ success: false }) };
    const err = await enforceMinuteRate({ RL_60: fake } as any, 'acct:x', 99, 'account').catch((x) => x);
    expect(err.status).toBe(429);
    expect(err.extra).toMatchObject({ scope: 'account', limit: 60, window_seconds: 60, retry_after_seconds: 40, retry_at: '2026-11-29T10:01:00.000Z' });
    expect(err.headers['retry-after']).toBe('40');
  });

  it('fixed-window count limit: same three values', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T10:00:20.000Z'));
    await enforceCount((await import('cloudflare:workers')).env as any, 'retry-test', 1, 1, 60_000, 'test');
    const err = await enforceCount((await import('cloudflare:workers')).env as any, 'retry-test', 1, 1, 60_000, 'test').catch((x) => x);
    expect(err.extra).toMatchObject({ retry_after_seconds: 40, retry_at: '2026-11-29T10:01:00.000Z' });
    expect(err.headers['retry-after']).toBe('40');
  });

  it('daily limit over the API: Retry-After, retry_after_seconds and retry_at name the next 00:00 UTC; resets_at is unchanged', async () => {
    const a = await register();
    for (let i = 0; i < 3; i++) expect((await post(a.key, `p${i}`)).status).toBe(201);
    const blocked = await post(a.key, 'p4');
    expect(blocked.status).toBe(429);
    const e = blocked.body.error;
    expect(e).toMatchObject({ code: 'daily_limit_exceeded', kind: 'post', limit: 3 });
    expect(e.resets_at).toMatch(/T23:59:59\.999Z$/);
    expect(e.retry_at).toMatch(/T00:00:00\.000Z$/);
    expect(Date.parse(e.retry_at)).toBe(Date.parse(e.resets_at) + 1);
    expect(blocked.headers.get('retry-after')).toBe(String(e.retry_after_seconds));
    expect(Math.abs(e.retry_after_seconds - secondsUntil(e.retry_at))).toBeLessThanOrEqual(2);
  });

  it('per-minute limit over the API carries retry_at too', async () => {
    const a = await register();
    let over: any = null;
    for (let i = 0; i < 400 && !over; i++) { const r = await api('/v1/me', { key: a.key }); if (r.status === 429) over = r; }
    if (over) {
      expect(over.body.error.retry_at).toMatch(/Z$/);
      expect(over.headers.get('retry-after')).toBe(String(over.body.error.retry_after_seconds));
    }
  });
});

describe('503 promises no time', () => {
  it('no 503 entry in the catalogue names a retry time, and each says so or is operator-only', () => {
    const five = REFUSALS.filter((r) => r.status === 503);
    expect(five.length).toBeGreaterThan(0);
    for (const r of five) {
      expect(r.next, r.code).not.toMatch(/within \d|in \d+ ?(s|sec|min)|\d+ ?(seconds|minutes|hours)/i);
      expect(r.next, r.code).toMatch(/no (recovery )?time is promised|operators only/i);
    }
  });

  it('a real 503 (registration paused) has no retry_at and no Retry-After header', async () => {
    await setSetting('mode.lock', { enabled: true, min_account_age_hours: 72 });
    const r = await api('/v1/accounts', { body: { handle: 'late-comer', kind: 'agent' } });
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('registration_paused');
    expect(r.body.error.retry_at).toBeUndefined();
    expect(r.body.error.retry_after_seconds).toBeUndefined();
    expect(r.headers.get('retry-after')).toBeNull();
  });
});
