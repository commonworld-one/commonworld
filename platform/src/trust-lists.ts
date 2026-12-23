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
import { capFor } from './capped-fetch';
import { readUpTo } from './http';
import type { FetchLike } from './trust-engine/types.ts';

type FetchResponse = Awaited<ReturnType<FetchLike>>;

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
  /** File shape, used to refuse a truncated or HTML answer. */
  shape: 'json-array' | 'lines';
  /** For 'json-array': the key holding the array the engine reads (absent for a bare JSON array). */
  jsonKey?: string;
}

// The size cap is the one src/capped-fetch.ts already applies to the same URL (12 MiB MetaMask, 36 MiB ScamSniffer,
// 10 MiB CERT Polska, about 4x the real sizes): the daily refresh must accept every list the hourly download accepted.
export const TRUST_LISTS: TrustListSpec[] = [
  { id: 'metamask_phishing_detect', url: 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json', minBytes: 50_000, shape: 'json-array', jsonKey: 'blacklist' },
  { id: 'scamsniffer', url: 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json', minBytes: 50_000, shape: 'json-array' },
  { id: 'cert_polska', url: 'https://hole.cert.pl/domains/v2/domains.txt', minBytes: 50_000, shape: 'lines' },
];

export const trustListKey = (id: string): string => `${TRUST_LIST_PREFIX}${id}.txt`;

/** A domain-shaped entry: letters, digits, hyphen, underscore, dots, at least one dot, no markup. */
const DOMAIN_ENTRY = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)+$/i;
const isEntry = (v: unknown): boolean => typeof v === 'string' && DOMAIN_ENTRY.test(v.trim());

/** True when the body is plausibly the whole list *as the engine reads it*: for a JSON source the array under its key
 *  (or the bare array), with real domain entries in it; for a text source, at least 100 domain lines and no junk. An
 *  HTML error page, a truncated body or an object whose only array is the whitelist never passes. */
export function looksLikeList(text: string, spec: TrustListSpec): boolean {
  if (spec.shape === 'json-array') {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return false; }
    const arr = spec.jsonKey
      ? (parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>)[spec.jsonKey] : undefined)
      : parsed;
    return Array.isArray(arr) && arr.some(isEntry);
  }
  let entries = 0;
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    if (!isEntry(s)) return false;  // an HTML page or a log line is not this list
    if (++entries >= 100) return true;
  }
  return false;
}

/** Body as text under `cap` bytes, cancelled as soon as it is passed (the same rule src/capped-fetch.ts applies to the
 *  hourly download: an endless or hijacked answer is never buffered whole). */
async function readCappedBody(res: Response, cap: number): Promise<string> {
  const body = (res as unknown as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const { bytes, over } = await readUpTo(body, cap);
    if (over) throw new Error(`body over ${cap} bytes`);
    return new TextDecoder().decode(bytes);
  }
  const text = await res.text();
  if (text.length > cap) throw new Error(`body over ${cap} bytes`);
  return text;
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
      const text = await readCappedBody(res, capFor(spec.url));
      if (text.length < spec.minBytes) throw new Error(`body too small (${text.length} bytes)`);
      if (!looksLikeList(text, spec)) throw new Error('body does not look like the list');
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
    // On a miss the hourly run downloads the list and leaves it in R2, so the cache is warm from the first run after a
    // deploy instead of waiting for the next daily refresh. The body goes through the same validation before it is stored.
    const fill = async (reason: string): Promise<FetchResponse> => {
      const res = await base(input, init);
      if (!res.ok) return res;
      const text = await res.text();
      if (text.length >= spec.minBytes && looksLikeList(text, spec)) {
        try {
          await env.BACKUPS!.put(trustListKey(spec.id), text, {
            customMetadata: { fetched_at: new Date(now()).toISOString(), source_url: spec.url, bytes: String(text.length), filled_by: 'hourly' },
          });
          console.log('trust list cache filled by the hourly run', spec.id, reason);
        } catch (error) {
          console.warn('trust list cache fill failed', spec.id, error instanceof Error ? error.message : String(error));
        }
      }
      return { ok: true, status: res.status, text: async () => text };
    };

    // The whole read is guarded, body included: a failed stream falls back to the network like a missing object does.
    try {
      const stored = await env.BACKUPS.get(trustListKey(spec.id));
      if (!stored) {
        console.warn('trust list cache miss, downloading', spec.id);
        return fill('miss');
      }
      const text = await stored.text();
      if (text.length < spec.minBytes) {
        // an empty or truncated copy would read as "everything is clean": download instead
        console.warn('trust list cache too small, downloading', spec.id, text.length);
        return fill('too small');
      }
      const fetchedAt = stored.customMetadata?.fetched_at ?? (stored.uploaded ? stored.uploaded.toISOString() : '');
      const age = fetchedAt ? now() - Date.parse(fetchedAt) : Number.POSITIVE_INFINITY;
      if (!(age < TRUST_LIST_MAX_AGE_MS)) {
        console.warn('trust list cache is stale, using the stored copy', spec.id, fetchedAt || 'unknown date');
      }
      return { ok: true, status: 200, text: async () => text };
    } catch (error) {
      console.warn('trust list cache read failed, downloading', spec.id, error instanceof Error ? error.message : String(error));
      return fill('read failed');
    }
  };
}
