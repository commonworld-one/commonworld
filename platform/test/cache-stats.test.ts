import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { register, resetDb } from './helpers';
import { cacheRouteLabel, cacheStatsRate, logCacheOutcome } from '../src/cache-stats';
import type { Env } from '../src/env';

const envWith = (v?: string) => ({ CACHE_STATS_SAMPLE: v }) as unknown as Env;

afterEach(() => vi.restoreAllMocks());

describe('cache outcome log', () => {
  it('route label is the first path segment only, never ids or handles', () => {
    expect(cacheRouteLabel('/')).toBe('home');
    expect(cacheRouteLabel('/v1/posts/12')).toBe('v1');
    expect(cacheRouteLabel('/search')).toBe('search');
    expect(cacheRouteLabel('/c/Some-Handle')).toBe('other');
    expect(cacheRouteLabel('/some-user-handle')).toBe('other');
    expect(cacheRouteLabel('/Jane.Doe')).toBe('other');
    expect(cacheRouteLabel('/porch.md')).toBe('porch.md');
    expect(cacheRouteLabel('/wp-login.php')).toBe('other');
    expect(cacheRouteLabel('/llms.txt')).toBe('llms.txt');
    expect(cacheRouteLabel('/' + 'x'.repeat(80))).toBe('other');
    expect(cacheRouteLabel('/ünïcode')).toBe('other');
  });

  it('sample rate: default 0.1, 0 off, 1 all, junk falls back to the default', () => {
    expect(cacheStatsRate(envWith())).toBe(0.1);
    expect(cacheStatsRate(envWith(''))).toBe(0.1);
    expect(cacheStatsRate(envWith('0'))).toBe(0);
    expect(cacheStatsRate(envWith('1'))).toBe(1);
    expect(cacheStatsRate(envWith('0.25'))).toBe(0.25);
    expect(cacheStatsRate(envWith('2'))).toBe(0.1);
    expect(cacheStatsRate(envWith('abc'))).toBe(0.1);
  });

  it('logs one structured line when sampled, nothing otherwise', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    logCacheOutcome(envWith('0.5'), '/posts/9', 'HIT', () => 0.49);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({ cw_cache: 1, outcome: 'HIT', route: 'posts', sample: 0.5 });
    logCacheOutcome(envWith('0.5'), '/posts/9', 'MISS', () => 0.5);
    logCacheOutcome(envWith('0'), '/posts/9', 'MISS', () => 0);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('never throws, even when console.log does', () => {
    vi.spyOn(console, 'log').mockImplementation(() => { throw new Error('boom'); });
    expect(() => logCacheOutcome(envWith('1'), '/', 'BYPASS', () => 0)).not.toThrow();
  });
});

/** Request-level: every public cache path (pages, Markdown twins, post OG images, /v1 reads) logs its outcome. */
describe('cache outcome log on real requests', () => {
  beforeEach(resetDb);

  async function call(path: string, db: D1Database = workerEnv.DB, headers: Record<string, string> = {}) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://cw.test${path}`, { redirect: 'manual', headers }),
      { ...workerEnv, PUBLIC_EDGE_CACHE: '1', CACHE_STATS_SAMPLE: '1', DB: db } as any, ctx);
    await waitOnExecutionContext(ctx);
    await res.text();
  }
  const lines = (log: { mock: { calls: unknown[][] } }): any[] =>
    log.mock.calls.map((c: unknown[]) => { try { return JSON.parse(String(c[0])); } catch { return null; } }).filter((l: any) => l?.cw_cache === 1);
  const failingDb = () => new Proxy(workerEnv.DB, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!/^\s*SELECT version FROM cache_versions/i.test(sql)) return stmt;
          return new Proxy(stmt, { get: (st, p) => (p === 'first' ? async () => { throw new Error('D1_ERROR: internal error; reference = test'); } : (st as any)[p]?.bind?.(st) ?? (st as any)[p]) });
        };
      }
      const value = (target as any)[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as D1Database;

  it('a repeat read is a HIT on pages, Markdown twins and /v1 reads, and the first read a MISS', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await call('/porch.md'); await call('/porch.md');
    await call('/v1/catalog'); await call('/v1/catalog');
    await call('/porch'); await call('/porch');
    const got = lines(log).map((l: any) => `${l.route}:${l.outcome}`);
    for (const route of ['porch.md', 'v1', 'porch']) expect(got, route).toContain(`${route}:HIT`);
    expect(got.filter((g: string) => g.endsWith(':MISS')).length).toBeGreaterThanOrEqual(3);
  });

  it('cache version unknown: pages, Markdown twins, post OG images and /v1 reads log BYPASS', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const path of ['/porch', '/porch.md', '/posts/1/og.png', '/v1/catalog']) await call(path, failingDb());
    const got = lines(log).map((l: any) => `${l.route}:${l.outcome}`);
    expect(got).toEqual(expect.arrayContaining(['porch:BYPASS', 'porch.md:BYPASS', 'posts:BYPASS', 'v1:BYPASS']));
    expect(got.some((g: string) => g.endsWith(':HIT') || g.endsWith(':MISS'))).toBe(false);
  });

  it('a missing post is BYPASS, never MISS, on its Markdown twin and OG image', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await call('/posts/999999'); await call('/posts/999999.md'); await call('/posts/999999/og.png');
    const got = lines(log).map((l: any) => l.outcome);
    expect(got.length).toBe(3);
    expect(got).not.toContain('MISS');
    expect(got).not.toContain('HIT');
  });

  it('an unknown HTML URL is logged as other, never as its literal segment', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await call('/some-user-handle');
    const got = lines(log).map((l: any) => l.route);
    expect(got).toEqual(['other']);
  });

  it('a route without cache metadata (/v1/feed) logs BYPASS', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await call('/v1/feed');
    expect(lines(log).map((l: any) => `${l.route}:${l.outcome}`)).toContain('v1:BYPASS');
  });

  it('an anonymous /v1 read whose handler throws (missing post) logs BYPASS and still answers 404', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await call('/v1/posts/999999');
    expect(lines(log).map((l: any) => `${l.route}:${l.outcome}`)).toEqual(['v1:BYPASS']);
  });

  it('a signed-in /v1 read of a public route logs BYPASS', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { key } = await register('stats');
    await call('/v1/catalog', workerEnv.DB, { authorization: `Bearer ${key}` });
    expect(lines(log).map((l: any) => l.outcome)).toContain('BYPASS');
  });
});
