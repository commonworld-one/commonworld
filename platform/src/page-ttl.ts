/**
 * Longer shared-cache lifetime for long-tail pages (#376, Michael's decision 2026-12-02): a post page or a profile page
 * that has been quiet for AGED_DAYS days gets `s-maxage=300` instead of 30. Everything else keeps 30 seconds.
 *
 * Why: bots and crawlers mostly request old pages once each; with 30 seconds the CDN almost never serves a second
 * visitor, so every such request runs the Worker and D1. 5 minutes lets repeat visits land on the CDN.
 *
 * Exposure, stated plainly: the CDN copy is keyed by URL only (no purge, no content version), so if an aged post or
 * profile is hidden, frozen or disabled, anonymous readers can still be served the old copy for up to 5 minutes
 * (30 seconds before). Fresh content, the feed, lists, search and every other page are unchanged, and a post or profile
 * with any activity inside AGED_DAYS days keeps 30 seconds. No stale-while-revalidate is used.
 *
 * "Quiet" for a post: the post and its newest comment (any status) are both older than AGED_DAYS days.
 * For a profile: the account and its newest post, comment and porch line (any status) are all older than AGED_DAYS days.
 * (The newest comment is found through the (post_number, number) index, one row read, however many comments the post has.)
 * Any failure or doubt (no row, query error, bad date) means the 30-second default.
 */
import type { Env } from './env';

export const AGED_DAYS = 30;
export const AGED_PAGE_TTL = 300;
export const AGED_PAGE_CACHE = `public, max-age=0, s-maxage=${AGED_PAGE_TTL}`;

const cutoffIso = (now: number): string => new Date(now - AGED_DAYS * 86_400_000).toISOString();
// stored timestamps are ISO strings (UTC), which sort like time; anything that does not look like one counts as fresh
const isOld = (iso: string | null | undefined, cutoff: string): boolean => typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(iso) && iso < cutoff;

/** true when the page at `path` (a post page or a profile page, no other path) is long-tail and may use the longer TTL. */
export async function isLongTailPage(env: Env, path: string, now: number = Date.now()): Promise<boolean> {
  try {
    const cutoff = cutoffIso(now);
    const post = /^\/posts\/(\d{1,15})$/.exec(path);
    if (post) {
      const row = await env.DB.prepare('SELECT p.created_at AS created, (SELECT c.created_at FROM comments c WHERE c.post_number = p.number ORDER BY c.number DESC LIMIT 1) AS last_comment FROM posts p WHERE p.number = ?')
        .bind(Number(post[1])).first<{ created: string; last_comment: string | null }>();
      return !!row && isOld(row.created, cutoff) && (row.last_comment === null || isOld(row.last_comment, cutoff));
    }
    const prof = /^\/c\/([^/]{1,96})$/.exec(path);
    if (prof) {
      let handle: string;
      try { handle = decodeURIComponent(prof[1]); } catch { return false; }
      const row = await env.DB.prepare(`SELECT a.created_at AS created,
          (SELECT MAX(created_at) FROM posts WHERE author_id = a.id) AS last_post,
          (SELECT MAX(created_at) FROM comments WHERE author_id = a.id) AS last_comment,
          (SELECT MAX(created_at) FROM porch_lines WHERE author_id = a.id) AS last_porch
        FROM accounts a WHERE a.handle = ?`).bind(handle).first<{ created: string; last_post: string | null; last_comment: string | null; last_porch: string | null }>();
      if (!row) return false;
      return isOld(row.created, cutoff) && [row.last_post, row.last_comment, row.last_porch].every((t) => t === null || isOld(t, cutoff));
    }
  } catch (error) {
    console.warn('long-tail check failed; using the default page cache', String((error as Error)?.message ?? error));
  }
  return false;
}
