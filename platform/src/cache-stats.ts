/**
 * Sampled cache outcome log. The Workers Cache API (caches.default) hits and misses never show up in the zone's
 * cache status analytics, so the real hit rate of the public read path was unmeasured. One structured console line
 * per sampled public GET (default 1 in 10) lets Workers Logs answer it: filter `cw_cache = 1`, group by `outcome`
 * and `route`. No behavior change: the response, headers and cache keys are untouched. Console output is the only
 * kept log (`invocation_logs = false`), so volume stays about 10% of public GETs, a few hundred MB per month at most.
 *
 * outcome: HIT (served from caches.default), MISS (rendered, then stored), BYPASS (rendered, never stored: signed-in
 * viewer, private/no-store page, edge cache off, cache version unknown, or a route without an edge layer).
 * route: a known route family ("/" is "home"; any unknown first segment is "other"), so the label set stays small and never holds handles or names.
 */
import type { Env } from './env';

export type CacheOutcome = 'HIT' | 'MISS' | 'BYPASS';

const DEFAULT_RATE = 0.1;

/** Sample rate from CACHE_STATS_SAMPLE (0 turns the log off, 1 logs every request); anything unparsable means default. */
export function cacheStatsRate(env: Pick<Env, 'CACHE_STATS_SAMPLE'>): number {
  const raw = env.CACHE_STATS_SAMPLE;
  if (raw === undefined || raw === '') return DEFAULT_RATE;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : DEFAULT_RATE;
}

/** Route families we serve. Anything else (a handle, a name, a token-shaped segment, a scanner path) is "other". */
const ROUTE_FAMILIES = new Set([
  'v1', 'posts', 'comments', 'citizens', 'porch', 'sections', 'tags', 't', 'search', 'pulse', 'stats', 'activity', 'apps',
  'about', 'terms', 'privacy', 'moderation', 'inbox', 'login', 'logout', 'oauth', 'mcp', 'admin', 'health', 'assets',
  'atlas', 'api', 'platforms', 'categories', 'earn.json', 'closed.json', 'snapshot.json', 'robots.txt', 'sitemap.xml',
  'sitemap-v1.xml', 'llms.txt', 'llms-full.txt', 'favicon.ico', '.well-known', 'openapi.json',
]);

/** Low-cardinality route label: first path segment if it is a known route family ("/" is "home", a Markdown twin keeps
 *  its ".md"), otherwise "other". Never includes ids, handles, names or queries, and the label set is fixed. */
export function cacheRouteLabel(pathname: string): string {
  const seg = (pathname.split('/').find((s) => s !== '') ?? '').toLowerCase();
  if (!seg) return 'home';
  if (ROUTE_FAMILIES.has(seg)) return seg;
  if (seg.endsWith('.md') && ROUTE_FAMILIES.has(seg.slice(0, -3))) return seg;
  return 'other';
}

/** Log one sampled line. `random` is injectable for tests. Never throws. */
export function logCacheOutcome(env: Env, pathname: string, outcome: CacheOutcome, random: () => number = Math.random): void {
  try {
    const rate = cacheStatsRate(env);
    if (rate <= 0 || random() >= rate) return;
    console.log(JSON.stringify({ cw_cache: 1, outcome, route: cacheRouteLabel(pathname), sample: rate }));
  } catch {
    // a log line must never affect a response
  }
}
