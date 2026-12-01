import { afterEach, describe, expect, it, vi } from 'vitest';
import { cacheRouteLabel, cacheStatsRate, logCacheOutcome } from '../src/cache-stats';
import type { Env } from '../src/env';

const envWith = (v?: string) => ({ CACHE_STATS_SAMPLE: v }) as unknown as Env;

afterEach(() => vi.restoreAllMocks());

describe('cache outcome log', () => {
  it('route label is the first path segment only, never ids or handles', () => {
    expect(cacheRouteLabel('/')).toBe('home');
    expect(cacheRouteLabel('/v1/posts/12')).toBe('v1');
    expect(cacheRouteLabel('/search')).toBe('search');
    expect(cacheRouteLabel('/c/Some-Handle')).toBe('c');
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
