/**
 * Trust list cache (src/trust-lists.ts): the three blocklists are stored in R2 by the daily TRUST_LISTS_CRON and served
 * to the hourly trust check from there. What matters here is the failure behaviour — a missing, stale or broken list must
 * never turn into "nothing is listed", which reads as "every domain is clean".
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { TRUST_LISTS, cachedTrustListFetch, looksLikeList, refreshTrustLists, trustListKey } from '../src/trust-lists';
import { runTrustCheck } from '../src/trust';
import type { FetchLike } from '../src/trust-engine/types.ts';
import type { Env } from '../src/env';
import { resetDb } from './helpers';

/** cloudflare:test types env from wrangler.toml; the Worker's own Env carries the RL_<tier> rate-limit index. */
const testEnv = env as unknown as Env;

const metamaskUrl = 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json';
const scamsnifferUrl = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json';
const certUrl = 'https://hole.cert.pl/domains/v2/domains.txt';
const metamask = TRUST_LISTS.find((l) => l.id === 'metamask_phishing_detect')!;
const NOW = Date.parse('2026-12-23T12:00:00Z');

/** Long enough to pass every size bound (the real lists are 2.5-9 MB). */
const entries = (suffix = '.phishing-example.test') => Array.from({ length: 4000 }, (_, i) => `scam-${i}${suffix}`);
const metamaskBody = (suffix?: string) => JSON.stringify({ version: 2, fuzzylist: [], whitelist: [], blacklist: entries(suffix) });
const scamsnifferBody = () => JSON.stringify(entries());
const certBody = () => entries().join('\n');

/** Real per-URL bodies: MetaMask is an object with a "blacklist" array, ScamSniffer a bare array, CERT Polska lines. */
const bodies: Record<string, () => string> = { [metamaskUrl]: () => metamaskBody(), [scamsnifferUrl]: scamsnifferBody, [certUrl]: certBody };

function fetchByUrl(over: Record<string, () => string | number> = {}): typeof fetch {
  return (async (input: string) => {
    const make = over[input] ?? bodies[input];
    const body = typeof make === 'function' ? make() : make;
    if (typeof body === 'number') return { ok: false, status: body, text: async () => '' };
    return { ok: true, status: 200, text: async () => body };
  }) as unknown as typeof fetch;
}

const fetchFailing: typeof fetch = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;

async function storedText(id: string): Promise<string | null> {
  const obj = await testEnv.BACKUPS!.get(trustListKey(id));
  return obj ? obj.text() : null;
}

async function seedCache(ageMs = 60_000): Promise<void> {
  for (const l of TRUST_LISTS) {
    await testEnv.BACKUPS!.put(trustListKey(l.id), bodies[l.url](), { customMetadata: { fetched_at: new Date(NOW - ageMs).toISOString() } });
  }
}

beforeEach(async () => {
  await resetDb();
  for (const l of TRUST_LISTS) await testEnv.BACKUPS!.delete(trustListKey(l.id));
});
afterEach(() => vi.unstubAllGlobals());

describe('refreshTrustLists', () => {
  it('stores every list when the sources answer', async () => {
    const out = await refreshTrustLists(testEnv, NOW, fetchByUrl());
    expect(out.every((r) => r.ok)).toBe(true);
    expect(await storedText('metamask_phishing_detect')).toBe(metamaskBody());
    const stored = await testEnv.BACKUPS!.get(trustListKey('metamask_phishing_detect'));
    expect(stored!.customMetadata?.fetched_at).toBe('2026-12-23T12:00:00.000Z');
  });

  it('keeps the previous copy when the source fails', async () => {
    await seedCache(2 * 86_400_000);
    const before = await storedText('metamask_phishing_detect');
    const out = await refreshTrustLists(testEnv, NOW, fetchFailing);
    expect(out.every((r) => r.ok)).toBe(false);
    expect(out[0].error).toContain('network down');
    expect(await storedText('metamask_phishing_detect')).toBe(before);
  });

  it('keeps the previous copy when the answer is empty, an error page, or a list that lost its entries', async () => {
    await seedCache(2 * 86_400_000);
    const before = await storedText('metamask_phishing_detect');
    const bad: (() => string | number)[] = [() => '', () => '<html>502 Bad Gateway</html>', () => JSON.stringify({ blacklist: [] }), () => 503];
    for (const make of bad) {
      const out = await refreshTrustLists(testEnv, NOW, fetchByUrl({ [metamaskUrl]: make }));
      expect(out.find((r) => r.id === 'metamask_phishing_detect')!.ok).toBe(false);
      expect(await storedText('metamask_phishing_detect')).toBe(before);
    }
  });

  it('refuses a body that is not the list the engine reads', () => {
    expect(looksLikeList(metamaskBody(), metamask)).toBe(true);
    expect(looksLikeList(scamsnifferBody(), TRUST_LISTS.find((l) => l.id === 'scamsniffer')!)).toBe(true);
    expect(looksLikeList(certBody(), TRUST_LISTS.find((l) => l.id === 'cert_polska')!)).toBe(true);
    // MetaMask: the engine reads "blacklist" only, so a big whitelist must not pass as a list
    expect(looksLikeList(JSON.stringify({ version: 2, whitelist: entries(), blacklist: [] }), metamask)).toBe(false);
    expect(looksLikeList(JSON.stringify({ version: 2, whitelist: entries() }), metamask)).toBe(false);
    expect(looksLikeList(JSON.stringify({ blacklist: ['not a domain', '<html>'] }), metamask)).toBe(false);
    expect(looksLikeList('<html>nope</html>', metamask)).toBe(false);
    expect(looksLikeList('a.example\nb.example', TRUST_LISTS.find((l) => l.id === 'cert_polska')!)).toBe(false);
  });

  it('refuses an HTML error page for the text list', async () => {
    const cert = TRUST_LISTS.find((l) => l.id === 'cert_polska')!;
    await seedCache(2 * 86_400_000);
    const before = await storedText('cert_polska');
    const html = ['<!doctype html><html><body>', ...Array.from({ length: 2000 }, (_, i) => `<p>error ${i}</p>`), '</body></html>'].join('\n');
    const out = await refreshTrustLists(testEnv, NOW, fetchByUrl({ [cert.url]: () => html }));
    expect(out.find((r) => r.id === 'cert_polska')!.ok).toBe(false);
    expect(await storedText('cert_polska')).toBe(before);
    expect(looksLikeList(html, cert)).toBe(false);
  });
});

describe('cachedTrustListFetch', () => {
  it('serves a stored list instead of the network', async () => {
    await seedCache();
    let called = 0;
    const base: FetchLike = async () => { called += 1; throw new Error('network should not be used'); };
    const res = await cachedTrustListFetch(testEnv, base, () => NOW)(metamaskUrl, {});
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain('scam-1.phishing-example.test');
    expect(called).toBe(0);
  });

  it('keeps serving a stale list instead of failing', async () => {
    await seedCache(3 * 86_400_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const base: FetchLike = async () => { throw new Error('network should not be used'); };
    const res = await cachedTrustListFetch(testEnv, base, () => NOW)(metamaskUrl, {});
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain('scam-1.phishing-example.test');
    expect(warn.mock.calls.some((c) => String(c[0]).includes('stale'))).toBe(true);
  });

  it('downloads when nothing is cached, and for URLs that are not lists', async () => {
    const asked: string[] = [];
    const base: FetchLike = async (input) => { asked.push(input); return { ok: true, status: 200, text: async () => 'network body' }; };
    const fetchLike = cachedTrustListFetch(testEnv, base, () => NOW);
    expect(await (await fetchLike(metamaskUrl, {})).text()).toBe('network body');
    expect(await (await fetchLike('https://transparencyreport.google.com/', {})).text()).toBe('network body');
    expect(asked).toEqual([metamaskUrl, 'https://transparencyreport.google.com/']);
  });

  it('fills the cache on a miss, so the next run reads it instead of downloading', async () => {
    let calls = 0;
    const base: FetchLike = async () => { calls += 1; return { ok: true, status: 200, text: async () => metamaskBody() }; };
    const fetchLike = cachedTrustListFetch(testEnv, base, () => NOW);
    expect(await (await fetchLike(metamaskUrl, {})).text()).toBe(metamaskBody());
    expect(calls).toBe(1);
    expect(await storedText('metamask_phishing_detect')).toBe(metamaskBody());
    const stored = await testEnv.BACKUPS!.get(trustListKey('metamask_phishing_detect'));
    expect(stored!.customMetadata?.filled_by).toBe('hourly');
    // second run: served from the cache, no second download
    expect(await (await fetchLike(metamaskUrl, {})).text()).toBe(metamaskBody());
    expect(calls).toBe(1);
  });

  it('does not store a body that is not the list', async () => {
    const base: FetchLike = async () => ({ ok: true, status: 200, text: async () => '<html>502</html>' });
    await cachedTrustListFetch(testEnv, base, () => NOW)(metamaskUrl, {});
    expect(await storedText('metamask_phishing_detect')).toBe(null);
  });

  it('downloads when the stored copy is empty or truncated', async () => {
    await testEnv.BACKUPS!.put(trustListKey('metamask_phishing_detect'), '');
    const base: FetchLike = async () => ({ ok: true, status: 200, text: async () => 'network body' });
    expect(await (await cachedTrustListFetch(testEnv, base, () => NOW)(metamaskUrl, {})).text()).toBe('network body');
    await testEnv.BACKUPS!.put(trustListKey('metamask_phishing_detect'), '{"blacklist":["a.example"');
    expect(await (await cachedTrustListFetch(testEnv, base, () => NOW)(metamaskUrl, {})).text()).toBe('network body');
  });
});

describe('runTrustCheck with the cache', () => {
  it('answers from the stored lists when the network is down', async () => {
    await seedCache();
    // every outbound request fails: Safe Browsing cannot answer, the three lists come from R2
    vi.stubGlobal('fetch', fetchFailing);
    const out = await runTrustCheck(testEnv, NOW, { sleep: async () => {} });
    expect(out.domains).toBe(3);
    expect(out.flagged).toEqual([]);
    const row = await testEnv.DB.prepare('SELECT status, sources FROM trust_checks WHERE domain = ? AND run_at = ?')
      .bind('commonworld.one', out.run_at).first<{ status: string; sources: string }>();
    expect(row?.status).toBe('clean');
    const parsed = JSON.parse(row!.sources) as { name: string; verdict: string }[];
    for (const id of TRUST_LISTS.map((l) => l.id)) {
      expect(parsed.find((s) => s.name === id)?.verdict).toBe('clean');
    }
    expect(parsed.find((s) => s.name === 'google_safe_browsing')?.verdict).toBe('no_data');
  });

  it('flags a domain that the cached list holds, with no network at all', async () => {
    await seedCache();
    await testEnv.BACKUPS!.put(trustListKey('metamask_phishing_detect'), JSON.stringify({ version: 2, blacklist: ['staging.commonworld.one', ...entries()] }), {
      customMetadata: { fetched_at: new Date(NOW - 60_000).toISOString() },
    });
    vi.stubGlobal('fetch', fetchFailing);
    const out = await runTrustCheck(testEnv, NOW, { sleep: async () => {} });
    expect(out.flagged).toEqual(['staging.commonworld.one']);
    expect(out.source_errors).toBeGreaterThan(0);
  });
});
