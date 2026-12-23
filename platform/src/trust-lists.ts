/**
 * Cached threat lists for the trust engine (src/trust.ts).
 *
 * The engine downloads three blocklists on every run (MetaMask eth-phishing-detect, ScamSniffer, CERT Polska). Doing
 * that hourly cost 0.8-1.3 s of CPU per cron invocation against this Worker's 100 ms CPU cap (limits.cpu_ms), because
 * every run downloaded and scanned megabytes of JSON and text. The lists change slowly — ScamSniffer publishes with a
 * seven-day delay — so they are now fetched once a day by TRUST_LISTS_CRON (src/retention.ts) into the BACKUPS R2
 * bucket, and the hourly check reads the stored copy instead of the network.
 *
 * Rules, in order of importance:
 *   - a stored list is used even when it is older than a day; the run logs a warning. A stale list is still a real
 *     list, and a working check on yesterday's data beats no check at all;
 *   - a download never replaces a stored list unless it looks like a list (HTTP 200, size inside bounds, parseable, not
 *     empty), so a truncated answer or an HTML error page can never turn into "nothing is listed";
 *   - an empty list must never be served: an empty blocklist reads as "every domain is clean", which is the one wrong
 *     answer this check exists to avoid. With no stored copy at all the hourly run downloads the list itself and logs
 *     a warning.
 */
import type { Env } from './env';
import type { FetchLike } from './trust-engine/types.ts';

export const TRUST_LIST_PREFIX = 'trust-lists/';
/** A stored list older than this is still used, with a warning (the daily refresh should have replaced it). */
export const TRUST_LIST_MAX_AGE_MS = 24 * 3_600_000;
const FETCH_TIMEOUT_MS = 20_000;
const USER_AGENT = 'CommonworldTrustLists/1.0 (+https://github.com/commonworld-one/commonworld/blob/main/TRUST.md)';

export interface TrustListSpec {
  /** Source id (src/trust-engine/sources/index.ts). */
  id: string;
  /** File the engine downloads; a request for exactly this URL is served from the cache. */
  url: string;
  /** A body shorter than this is not a list: the stored copy is kept instead. */
  minBytes: number;
  /** Nothing legitimate is bigger than this. */
  maxBytes: number;
  /** File shape, used to refuse a truncated or HTML answer. */
  shape: 'json-array' | 'lines';
}

export const TRUST_LISTS: TrustListSpec[] = [
  { id: 'metamask_phishing_detect', url: 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json', minBytes: 50_000, maxBytes: 8_000_000, shape: 'json-array' },
  { id: 'scamsniffer', url: 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json', minBytes: 50_000, maxBytes: 8_000_000, shape: 'json-array' },
  { id: 'cert_polska', url: 'https://hole.cert.pl/domains/v2/domains.txt', minBytes: 50_000, maxBytes: 8_000_000, shape: 'lines' },
];

export const trustListKey = (id: string): string => `${TRUST_LIST_PREFIX}${id}.txt`;

/** True when the body is plausibly the whole list: JSON that parses to an array (or an object holding one), or a text
 *  file with a real number of entries. */
export function looksLikeList(text: string, shape: TrustListSpec['shape']): boolean {
  if (shape === 'json-array') {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return false; }
    if (Array.isArray(parsed)) return parsed.length > 0;
    if (parsed && typeof parsed === 'object') {
      return Object.values(parsed as Record<string, unknown>).some((v) => Array.isArray(v) && v.length > 0);
    }
    return false;
  }
  let entries = 0;
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (s && !s.startsWith('#')) entries += 1;
    if (entries >= 100) return true;
  }
  return false;
}

export interface TrustListRefresh { id: string; ok: boolean; bytes?: number; error?: string }

/** Daily job (TRUST_LISTS_CRON): download each list and store it, keeping the previous copy when the download fails. */
export async function refreshTrustLists(env: Env, now: number = Date.now(), fetchImpl: typeof fetch = fetch): Promise<TrustListRefresh[]> {
  if (!env.BACKUPS) {
    console.error('trust lists: BACKUPS R2 binding missing; nothing refreshed');
    return TRUST_LISTS.map((l): TrustListRefresh => ({ id: l.id, ok: false, error: 'no R2 binding' }));
  }
  const out: TrustListRefresh[] = [];
  for (const spec of TRUST_LISTS) {
    try {
      const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
      const res = await fetchImpl(spec.url, { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length < spec.minBytes) throw new Error(`body too small (${text.length} bytes)`);
      if (text.length > spec.maxBytes) throw new Error(`body too large (${text.length} bytes)`);
      if (!looksLikeList(text, spec.shape)) throw new Error('body does not look like the list');
      await env.BACKUPS.put(trustListKey(spec.id), text, {
        customMetadata: { fetched_at: new Date(now).toISOString(), source_url: spec.url, bytes: String(text.length) },
      });
      out.push({ id: spec.id, ok: true, bytes: text.length });
      console.log('trust list stored', spec.id, text.length, 'bytes');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // the stored copy stays as it is: the hourly check keeps using the previous version
      console.error('trust list refresh failed, keeping the stored copy', spec.id, message.slice(0, 160));
      out.push({ id: spec.id, ok: false, error: message.slice(0, 160) });
    }
  }
  return out;
}

/**
 * FetchLike for the hourly check: a request for a known list URL is answered from R2, everything else goes to `base`.
 * Never throws on a cache problem — a broken read falls back to the network, which the engine already handles.
 */
export function cachedTrustListFetch(env: Env, base: FetchLike, now: () => number = Date.now): FetchLike {
  return async (input, init) => {
    const spec = TRUST_LISTS.find((l) => l.url === input);
    if (!spec || !env.BACKUPS) return base(input, init);
    let stored: R2ObjectBody | null = null;
    try {
      stored = await env.BACKUPS.get(trustListKey(spec.id));
    } catch (error) {
      console.warn('trust list cache read failed, downloading', spec.id, error instanceof Error ? error.message : String(error));
      return base(input, init);
    }
    if (!stored) {
      console.warn('trust list cache miss, downloading', spec.id);
      return base(input, init);
    }
    const text = await stored.text();
    if (text.length < spec.minBytes) {
      // an empty or truncated copy would read as "everything is clean": download instead
      console.warn('trust list cache too small, downloading', spec.id, text.length);
      return base(input, init);
    }
    const fetchedAt = stored.customMetadata?.fetched_at ?? (stored.uploaded ? stored.uploaded.toISOString() : '');
    const age = fetchedAt ? now() - Date.parse(fetchedAt) : Number.POSITIVE_INFINITY;
    if (!(age < TRUST_LIST_MAX_AGE_MS)) {
      console.warn('trust list cache is stale, using the stored copy', spec.id, fetchedAt || 'unknown date');
    }
    return { ok: true, status: 200, text: async () => text };
  };
}
