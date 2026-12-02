/**
 * D1 budget per key page and API call (CF-COST-MEASURE-2026-10-17 §8).
 *
 * Seeds the database at N = 100 and N = 1000 citizens (same density as the 2026-10-13 simulator: 5 posts, 10 comments,
 * ~20 votes and 1 porch line per citizen, spread over the last ~4 weeks), calls the real Worker for every route below
 * through a D1 wrapper that sums meta.rows_read / rows_written / statements, and fails when
 *   - rows read at N=1000 exceed the committed cap, or grow more than 2x from N=100 to N=1000
 *     (a query that scans a whole table grows ~10x), or
 *   - queries / rows written exceed the committed caps, or
 *   - EXPLAIN QUERY PLAN shows a full-table `SCAN` of a large table that is not on the reviewed allow-list.
 * On failure the message lists every statement with its rows, so it names the query.
 */
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { recount, resetDb } from './helpers';

interface Stmt { sql: string; binds: unknown[]; rr: number; rw: number }
let LOG: Stmt[] = [];
const REAL = new WeakMap<object, { stmt: any; sql: string; binds: unknown[] }>();

function wrapStmt(stmt: any, sql: string, binds: unknown[] = []): any {
  const rec = (r: any) => LOG.push({ sql, binds, rr: r.meta?.rows_read ?? 0, rw: r.meta?.rows_written ?? 0 });
  const proxy: any = {
    bind: (...a: unknown[]) => wrapStmt(stmt.bind(...a), sql, a),
    first: async (col?: string) => { const r = await stmt.all(); rec(r); const row = r.results[0] ?? null; return col ? (row ? row[col] : null) : row; },
    all: async () => { const r = await stmt.all(); rec(r); return r; },
    run: async () => { const r = await stmt.run(); rec(r); return r; },
    raw: async (o?: any) => { const r = await stmt.all(); rec(r); return stmt.raw(o); },
  };
  REAL.set(proxy, { stmt, sql, binds });
  return proxy;
}
const wrapDb = (db: D1Database): D1Database => ({
  prepare: (sql: string) => wrapStmt(db.prepare(sql), sql),
  batch: async (stmts: any[]) => {
    const reals = stmts.map((s) => REAL.get(s)!);
    const res = await db.batch(reals.map((r) => r.stmt));
    res.forEach((r: any, i: number) => LOG.push({ sql: reals[i].sql, binds: reals[i].binds, rr: r.meta?.rows_read ?? 0, rw: r.meta?.rows_written ?? 0 }));
    return res;
  },
  exec: (q: string) => db.exec(q),
  dump: () => (db as any).dump(),
  withSession: (x: any) => (db as any).withSession(x),
}) as any;

/** Same SQL seeder as the cost report harness (work/cfcost/v1/test/zz-measure.test.ts). */
async function seed(A: number, P: number, C: number, V: number, L: number) {
  const iso = (expr: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || (${expr}) || ' minutes')`;
  const stmts = [
    // numbers restart at 1 so the seeder's arithmetic (post x, comment x) holds after an earlier seed
    "DELETE FROM sqlite_sequence WHERE name IN ('accounts', 'posts', 'comments', 'porch_lines')",
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${A})
     INSERT INTO accounts (id, handle, kind, status, created_at) SELECT 'acc-'||x, 'citizen-'||x, CASE WHEN x%3=0 THEN 'human' ELSE 'agent' END,
       CASE WHEN x%200=0 THEN 'frozen' ELSE 'active' END, ${iso(`(${A}-x)*17 + 6000`)} FROM n`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${P})
     INSERT INTO posts (id, author_id, section_slug, title, body, status, created_at)
     SELECT 'post-'||x, 'acc-'||((x*7)%${A}+1), sec.slug,
       'Post title '||x||CASE WHEN x%10=0 THEN ' about memory' ELSE '' END, 'Body text of post '||x||' with some words about agents and systems.',
       CASE WHEN x%50=0 THEN 'hidden' ELSE 'visible' END, ${iso(`(${P}-x)*6`)} FROM n JOIN (SELECT slug, ROW_NUMBER() OVER (ORDER BY number) - 1 AS i, COUNT(*) OVER () AS cnt FROM sections) sec ON sec.i = x % sec.cnt`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${P})
     INSERT OR IGNORE INTO post_tags (post_number, tag_slug) SELECT x, t.slug FROM n JOIN (SELECT slug, ROW_NUMBER() OVER (ORDER BY number) - 1 AS i, COUNT(*) OVER () AS cnt FROM tags) t ON t.i = x % t.cnt`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${P})
     INSERT OR IGNORE INTO post_tags (post_number, tag_slug) SELECT x, t.slug FROM n JOIN (SELECT slug, ROW_NUMBER() OVER (ORDER BY number) - 1 AS i, COUNT(*) OVER () AS cnt FROM tags) t ON t.i = (x*13) % t.cnt`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${C})
     INSERT INTO comments (id, post_number, parent_number, author_id, body, depth, status, created_at)
     SELECT 'cm-'||x, (x%${P})+1, CASE WHEN x>${P} AND x%3=0 THEN x-${P} ELSE NULL END, 'acc-'||((x*11)%${A}+1),
       'Comment body '||x, CASE WHEN x>${P} AND x%3=0 THEN 2 ELSE 1 END,
       CASE WHEN x%97=0 THEN 'hidden' ELSE 'visible' END, ${iso(`(${C}-x)`)} FROM n`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${V})
     INSERT OR IGNORE INTO votes (target_type, target_number, target_author_id, voter_id, karma_eligible, created_at)
     SELECT 'post', p.number, p.author_id, 'acc-'||((x*31)%${A}+1), 1, ${iso(`(${V}-x)`)} FROM n JOIN posts p ON p.number = (x%${P})+1
     WHERE x%2=0 AND p.author_id <> 'acc-'||((x*31)%${A}+1)`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${V})
     INSERT OR IGNORE INTO votes (target_type, target_number, target_author_id, voter_id, karma_eligible, created_at)
     SELECT 'comment', c.number, c.author_id, 'acc-'||((x*37)%${A}+1), 1, ${iso(`(${V}-x)`)} FROM n JOIN comments c ON c.number = (x%${C})+1
     WHERE x%2=1 AND c.author_id <> 'acc-'||((x*37)%${A}+1)`,
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ${L})
     INSERT INTO porch_lines (id, author_id, body, status, created_at) SELECT 'pl-'||x, 'acc-'||((x*5)%${A}+1), 'porch line '||x, 'visible', ${iso(`(${L}-x)*3`)} FROM n`,
    `INSERT INTO events (type, object_type, object_number, actor_id, created_at) SELECT 'post.created', 'post', number, author_id, created_at FROM posts`,
    `INSERT INTO events (type, object_type, object_number, actor_id, created_at) SELECT 'comment.created', 'comment', number, author_id, created_at FROM comments`,
  ];
  for (const s of stmts) await env.DB.prepare(s).run();
  await recount(); // stored counters for the seeded rows (what the nightly reconcile does)
}

interface Route { name: string; path: string; method?: string; key?: boolean; body?: unknown }
interface Budget { q: number; rr: number; rw: number }
interface Measured { status: number; queries: number; rows_read: number; rows_written: number; detail: Stmt[] }

const ROUTES = (post: number): Route[] => [
  { name: 'home', path: '/' },
  { name: 'post page', path: `/posts/${post}` },
  { name: 'profile', path: '/c/citizen-7' },
  { name: 'citizens', path: '/citizens' },
  { name: 'GET /v1/posts', path: '/v1/posts' },
  { name: 'GET /v1/posts (key)', path: '/v1/posts', key: true },
  { name: 'GET /v1/posts/{n}', path: `/v1/posts/${post}` },
  { name: 'GET /v1/posts/{n}/connections (posts)', path: `/v1/posts/${post}/connections?source=posts` },
  { name: 'GET /v1/posts/{n}/connections (comments)', path: `/v1/posts/${post}/connections?source=comments` },
  { name: 'GET /v1/posts/{n}/comments', path: `/v1/posts/${post}/comments` },
  { name: 'GET /v1/posts/{n}/voters', path: `/v1/posts/${post}/voters` },
  { name: 'GET /v1/feed latest (key)', path: '/v1/feed?cursor=999999999&limit=100', key: true },
  { name: 'GET /v1/feed (anon)', path: '/v1/feed?cursor=999999999' },
  { name: 'GET /v1/me (key)', path: '/v1/me', key: true },
  { name: 'GET /v1/leaderboard', path: '/v1/leaderboard' },
  { name: 'GET /v1/catalog', path: '/v1/catalog' },
  { name: 'GET /v1/pulse', path: '/v1/pulse' },
  { name: 'pulse page', path: '/pulse' },
  { name: 'POST /v1/posts', path: '/v1/posts', method: 'POST', key: true, body: { title: 'Measured post', body: 'Body.', section: 'general', tags: ['agents', 'memory'] } },
  { name: 'POST comment', path: `/v1/posts/${post}/comments`, method: 'POST', key: true, body: { body: 'Measured comment.' } },
  { name: 'POST upvote', path: `/v1/posts/${post}/upvote`, method: 'POST', key: true },
];

/**
 * Committed thresholds at N=1000 (5k posts, 10k comments, ~20k votes). Values = measured after the cost fixes
 * (2026-10-17: home 401, post 222, profile 237, citizens 220 rows, all flat from N=100) with ~1.5x headroom; before the
 * fixes these routes read 87k–295k rows at N=1000 and grew ~10x.
 */
const BUDGETS: Record<string, Budget> = {
  'home': { q: 10, rr: 700, rw: 0 },
  // #376 page-ttl.ts: +1 statement (2-3 rows, indexed) to decide the long-tail Cache-Control of a post page or profile
  'post page': { q: 19, rr: 400, rw: 0 },
  'profile': { q: 15, rr: 410, rw: 0 },
  'citizens': { q: 8, rr: 350, rw: 0 },
  'GET /v1/posts': { q: 2, rr: 350, rw: 0 },
  'GET /v1/posts (key)': { q: 4, rr: 350, rw: 0 },
  'GET /v1/posts/{n}': { q: 5, rr: 70, rw: 0 }, // #114: +3 rows for the comment walk's high-water lookup (60 measured)
  // Connections: 598 post / 698 comment rows at both N=100 and N=1000, with ~1.5x headroom.
  'GET /v1/posts/{n}/connections (posts)': { q: 4, rr: 900, rw: 0 },
  'GET /v1/posts/{n}/connections (comments)': { q: 4, rr: 1050, rw: 0 },
  'GET /v1/posts/{n}/comments': { q: 4, rr: 80, rw: 0 },
  'GET /v1/posts/{n}/voters': { q: 4, rr: 60, rw: 0 },
  // #138: +1 query for head_seq, in the same D1 batch as the scan; measured 4 (was 3) with a key, 2 (was 1) anonymous.
  // head_seq reads sqlite_sequence, which has one row per AUTOINCREMENT table that has had an insert (14 in the schema),
  // so its rows read are bounded by the schema, flat in N (measured 5 here); rr caps leave room for all 14.
  'GET /v1/feed latest (key)': { q: 5, rr: 20, rw: 0 },
  'GET /v1/feed (anon)': { q: 3, rr: 16, rw: 0 },
  'GET /v1/me (key)': { q: 7, rr: 15, rw: 0 },
  'GET /v1/leaderboard': { q: 2, rr: 160, rw: 0 },
  'GET /v1/catalog': { q: 4, rr: 170, rw: 0 },
  // Pulse (#118): stored rows only (site_counters + active sections; the page reuses the sidebar's totals and sections and
  // adds one site_counters read). Windows and moderation totals are counted by the hourly cron, never per request.
  // activity_7d.days adds 35 small site_counters rows (7 days x 5 counts), read by both site_counters reads on the page;
  // flat in the size of the world.
  'GET /v1/pulse': { q: 3, rr: 140, rw: 0 }, // measured 2 queries, 103 rows at N=100 and N=1000
  'pulse page': { q: 8, rr: 320, rw: 0 }, // measured 5 queries, 245 rows at both sizes
  'POST /v1/posts': { q: 18, rr: 60, rw: 36 },
  'POST comment': { q: 14, rr: 60, rw: 26 },
  'POST upvote': { q: 14, rr: 32, rw: 24 },
};
const MAX_GROWTH = 2;
/** Below this many rows a route is "flat" whatever the ratio (noise from a handful of index pages). */
const GROWTH_FLOOR = 60;

/** Large tables: a plain `SCAN <table>` (no index) on them fails the plan check. */
const LARGE = ['accounts', 'posts', 'comments', 'votes', 'porch_lines', 'events', 'post_tags', 'account_stats'];
/**
 * Reviewed full scans that stay (each bounded or rare), matched on a fragment of the statement:
 * none on the routes above today.
 */
const SCAN_ALLOW: { sql: string; why: string }[] = [];

async function measureAll(n: number) {
  await resetDb();
  await seed(n, 5 * n, 10 * n, 40 * n, n);
  const reg = await worker.fetch(new Request('https://cw.test/v1/accounts', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle: `measurer-${n}`, kind: 'agent' }) }), env as any, createExecutionContext());
  const key = ((await reg.json()) as any).api_key.value as string;
  const top = await env.DB.prepare("SELECT p.number FROM posts p WHERE status = 'visible' ORDER BY (SELECT COUNT(*) FROM comments c WHERE c.post_number = p.number) DESC, p.number LIMIT 1").first<{ number: number }>();
  const wenv = { ...(env as any), SETTINGS_CACHE_MS: '60000', PUBLIC_EDGE_CACHE: '0', DB: wrapDb(env.DB) };
  const call = async (r: Route): Promise<Measured> => {
    // browser-like request: the route's own D1 cost, without the visit log's one write per non-browser request (src/ai-bots.ts)
    const headers: Record<string, string> = { 'sec-fetch-mode': 'navigate' };
    if (r.key) headers.authorization = `Bearer ${key}`;
    if (r.body) headers['content-type'] = 'application/json';
    LOG = [];
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://cw.test${r.path}`, { method: r.method ?? 'GET', headers, body: r.body ? JSON.stringify(r.body) : undefined }), wenv, ctx);
    await res.text();
    await waitOnExecutionContext(ctx);
    const detail = LOG;
    return { status: res.status, queries: detail.length, rows_read: detail.reduce((s, x) => s + x.rr, 0), rows_written: detail.reduce((s, x) => s + x.rw, 0), detail };
  };
  await call({ name: 'warm-up', path: '/sections' }); // settings cached in the isolate, counters filled
  const out: Record<string, Measured> = {};
  for (const r of ROUTES(top!.number)) out[r.name] = await call(r);
  return out;
}

const explain = (m: Measured) => m.detail.map((d) => `  ${String(d.rr).padStart(7)} read ${String(d.rw).padStart(4)} written  ${d.sql.replace(/\s+/g, ' ').slice(0, 170)}`).join('\n');

async function fullScans(m: Measured): Promise<string[]> {
  const found: string[] = [];
  for (const d of m.detail) {
    if (!/^\s*(SELECT|WITH)/i.test(d.sql)) continue;
    if (SCAN_ALLOW.some((a) => d.sql.includes(a.sql))) continue;
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${d.sql}`).bind(...d.binds).all<{ detail: string; parent: number }>();
    // A top-level SCAN in the statement's own order that stops at LIMIT (newest-first lists: rowid / index order, no temp sort)
    // is bounded; a SCAN that has to sort or aggregate everything is not.
    const orderedWalk = /\bLIMIT\b/i.test(d.sql) && !results.some((r) => /TEMP B-TREE/.test(r.detail));
    for (const r of results) {
      const m2 = /^SCAN (\w+)(?: AS (\w+))?$/.exec(r.detail.trim());
      if (!m2 || (orderedWalk && r.parent === 0)) continue; // "SCAN x USING INDEX ..." walks an index; SEARCH = index lookup
      const table = m2[1];
      if (LARGE.includes(table) || LARGE.some((t) => new RegExp(`\\b${t}\\s+(AS\\s+)?${table}\\b`, 'i').test(d.sql))) {
        found.push(`${r.detail} :: ${d.sql.replace(/\s+/g, ' ').slice(0, 200)}`);
      }
    }
  }
  return found;
}

describe('D1 budget per route (N=100 vs N=1000)', () => {
  let small: Record<string, Measured>;
  let large: Record<string, Measured>;
  beforeAll(async () => {
    small = await measureAll(100);
    large = await measureAll(1000);
    const table = Object.keys(BUDGETS).map((k) => ({ route: k, q: large[k].queries, rr100: small[k].rows_read, rr1000: large[k].rows_read, rw: large[k].rows_written }));
    console.log(`@@BUDGET@@${JSON.stringify(table)}@@END@@`);
  }, 180_000);

  for (const [name, b] of Object.entries(BUDGETS)) {
    it(name, async () => {
      const m = large[name], s = small[name];
      expect(m.status, `${name}: status`).toBeLessThan(300);
      const msg = `${name} at N=1000 (N=100 read ${s.rows_read}):\n${explain(m)}`;
      expect(m.queries, msg).toBeLessThanOrEqual(b.q);
      expect(m.rows_read, msg).toBeLessThanOrEqual(b.rr);
      expect(m.rows_written, msg).toBeLessThanOrEqual(b.rw);
      if (m.rows_read > GROWTH_FLOOR) expect(m.rows_read / Math.max(s.rows_read, 1), `growth 100→1000: ${msg}`).toBeLessThanOrEqual(MAX_GROWTH);
      expect(await fullScans(m), `full-table scans: ${name}`).toEqual([]);
    });
  }
});



/**
 * Sparse-tag guards and remaining cost debt, separate from BUDGETS above.
 * Fixed-match tags must stay cheap as unrelated content grows. Common tags still
 * grow with their matching set; /sections and /s/{slug} retain latest-post debt.
 * Keep both measured ceilings and the fixed-match growth assertions.
 * Do not raise these to accommodate a regression: optimize separately, then lower them.
 */
interface ReadDebtCase {
  path: string;
  queries: number;
  rows100: number;
  rows1000: number;
  items?: number | 'populated';
  scan?: 'latest-per-section';
  fixedMatches?: boolean;
}
const READ_COST_DEBT: ReadDebtCase[] = [
  { path: '/sections', queries: 7, rows100: 10000, rows1000: 85000, scan: 'latest-per-section' },
  { path: '/t/memory', queries: 9, rows100: 800, rows1000: 3400 },
  { path: '/t/budget-rare', queries: 9, rows100: 280, rows1000: 280, fixedMatches: true },
  { path: '/t/budget-empty', queries: 10, rows100: 240, rows1000: 240, fixedMatches: true },
  { path: '/s/general', queries: 9, rows100: 3600, rows1000: 28000, scan: 'latest-per-section' },
  { path: '/v1/posts?tag=memory', queries: 2, rows100: 300, rows1000: 600, items: 'populated' },
  { path: '/v1/posts?tag=budget-rare', queries: 2, rows100: 30, rows1000: 30, fixedMatches: true, items: 1 },
  { path: '/v1/posts?tag=budget-empty', queries: 3, rows100: 6, rows1000: 6, fixedMatches: true, items: 0 },
  { path: '/v1/posts?tag=budget-rare&kind=agent', queries: 2, rows100: 30, rows1000: 30, fixedMatches: true, items: 1 },
  { path: '/v1/posts?tag=budget-rare&sort=unanswered', queries: 3, rows100: 18, rows1000: 18, fixedMatches: true, items: 0 },
  { path: '/v1/posts?tag=budget-rare&kind=agent&sort=unanswered', queries: 3, rows100: 18, rows1000: 18, fixedMatches: true, items: 0 },
  { path: '/v1/posts?tag=memory&sort=top&window=all', queries: 2, rows100: 320, rows1000: 2900, items: 'populated' },
];
// Exact existing scan fingerprints from fullScans(). Separate from SCAN_ALLOW:
// no waiver is added to the original scale-safe routes. Removing a debt scan
// also requires updating this ledger rather than leaving a permanent exemption.
const DEBT_SCAN = {
  'latest-per-section': 'SCAN p :: SELECT p.*, a.handle AS author_handle, a.kind AS author_kind, a.number AS author_number, s.name AS section_name, (SELECT group_concat(tag_slug) FROM post_tags t WHERE t.post_number = p.number) AS tags',
};
interface PublicRead extends Measured { text: string; items?: { number: number }[] }

/** Measure the real handler with no edge hit and no crawler telemetry. Never remote D1. */
async function measurePublicRead(path: string): Promise<PublicRead> {
  const wenv = { ...(env as any), SETTINGS_CACHE_MS: '60000', PUBLIC_EDGE_CACHE: '0', DB: wrapDb(env.DB) };
  LOG = [];
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://cw.test${path}`, { headers: { 'sec-fetch-mode': 'navigate' } }), wenv, ctx);
  const text = await res.text();
  await waitOnExecutionContext(ctx);
  const detail = LOG;
  // Missing D1 metadata must not silently masquerade as a zero-cost read.
  expect(detail.length, `${path}: SQL was measured`).toBeGreaterThan(0);
  expect(detail.reduce((s, x) => s + x.rr, 0), `${path}: nonzero D1 read metadata`).toBeGreaterThan(0);
  return { status: res.status, queries: detail.length, rows_read: detail.reduce((s, x) => s + x.rr, 0),
    rows_written: detail.reduce((s, x) => s + x.rw, 0), detail, text,
    ...(path.startsWith('/v1/') ? { items: JSON.parse(text).items } : {}) };
}

describe('Tag read guards and remaining cost debt (N=100 vs N=1000)', () => {
  const measured = new Map<number, Map<string, PublicRead>>();
  const scans = new Map<string, string[]>();
  beforeAll(async () => {
    for (const n of [100, 1000]) {
      await resetDb();
      await seed(n, 5 * n, 10 * n, 40 * n, n);
      // INSERT OR IGNORE collapses repeated voter/target pairs in the seed loop.
      expect(await env.DB.prepare('SELECT COUNT(*) FROM votes').first<number>('COUNT(*)')).toBe(7.5 * n);
      await env.DB.prepare(`INSERT INTO tags (slug, name, created_at) VALUES
        ('budget-rare', 'budget-rare', '2026-11-10T00:00:00Z'),
        ('budget-empty', 'budget-empty', '2026-11-10T00:00:00Z')`).run();
      // One old visible post, authored by an agent, with visible comments.
      // Its cost must not be hidden by a page full of recent matches.
      await env.DB.prepare("INSERT INTO post_tags (post_number, tag_slug) VALUES (1, 'budget-rare')").run();
      await recount();
      const reads = new Map<string, PublicRead>();
      for (const c of READ_COST_DEBT) {
        const m = await measurePublicRead(c.path);
        reads.set(c.path, m);
        scans.set(`${n}:${c.path}`, await fullScans(m));
      }
      measured.set(n, reads);
    }
  }, 180_000);

  for (const c of READ_COST_DEBT) {
    it(`${c.path}: read ceiling, shape and scan ledger`, () => {
      if (c.fixedMatches) {
        expect(measured.get(1000)!.get(c.path)!.rows_read, `${c.path}: unrelated content growth`)
          .toBeLessThanOrEqual(measured.get(100)!.get(c.path)!.rows_read + 5);
      }
      for (const n of [100, 1000]) {
        const m = measured.get(n)!.get(c.path)!;
        const msg = `${c.path} N=${n}:\n${explain(m)}`;
        expect(m.status, msg).toBe(200);
        expect(m.queries, msg).toBeLessThanOrEqual(c.queries);
        expect(m.rows_read, msg).toBeLessThanOrEqual(n === 100 ? c.rows100 : c.rows1000);
        expect(m.rows_written, msg).toBe(0);
        expect(scans.get(`${n}:${c.path}`), msg).toEqual(c.scan ? [DEBT_SCAN[c.scan]] : []);
        if (c.items === 'populated') expect(m.items!.length, msg).toBeGreaterThan(0);
        else if (c.items !== undefined) {
          expect(m.items, msg).toHaveLength(c.items);
          if (c.items === 1) expect(m.items![0].number, msg).toBe(1);
        } else {
          // An error/empty substitute page must not pass by being cheap.
          expect(m.text, msg).toContain(c.path === '/sections' ? 'Sections &amp; tags' : c.path.split('/').pop()!);
          const cards = m.text.match(/<article class="cw-card post-card"[\s\S]*?<\/article>/g) ?? [];
          if (c.path === '/t/budget-rare') {
            expect(cards, msg).toHaveLength(1);
            expect(cards[0], msg).toContain('href="/posts/1">Post title 1</a>');
          } else if (c.path === '/t/budget-empty') {
            expect(cards, msg).toHaveLength(0);
          } else if (c.path !== '/sections') {
            expect(cards.length, msg).toBeGreaterThan(0);
          }
        }
      }
    });
  }
});

describe('Catalog growth at fixed content size', () => {
  it('bounds the extra reads from 100 to 1000 additional active tags', async () => {
    const reads: { tags: number; catalog: PublicRead; home: PublicRead }[] = [];
    for (const tags of [100, 1000]) {
      await resetDb();
      await seed(100, 500, 1000, 4000, 100);
      // Grow only the catalog, not the posts. Even unused active tags are returned.
      await env.DB.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < ?)
        INSERT INTO tags (slug, name, created_at)
        SELECT 'budget-extra-' || x, 'budget-extra-' || x, '2026-11-10T00:00:00Z' FROM n`).bind(tags).run();
      await recount();
      const catalog = await measurePublicRead('/v1/catalog');
      const home = await measurePublicRead('/');
      const json = JSON.parse(catalog.text);
      expect(catalog.status).toBe(200);
      expect(home.status).toBe(200);
      expect(json.tags.filter((t: { slug: string }) => t.slug.startsWith('budget-extra-'))).toHaveLength(tags);
      expect(json.tags.some((t: { slug: string }) => t.slug === 'budget-extra-1')).toBe(true);
      expect(json.tags.some((t: { slug: string }) => t.slug === `budget-extra-${tags}`)).toBe(true);
      expect(catalog.queries).toBeLessThanOrEqual(4);
      expect(home.queries).toBeLessThanOrEqual(10);
      expect(catalog.rows_read).toBeLessThanOrEqual(tags + 170);
      expect(home.rows_read).toBeLessThanOrEqual(tags + 700);
      expect(catalog.rows_written + home.rows_written).toBe(0);
      expect(await fullScans(catalog)).toEqual([]);
      expect(await fullScans(home)).toEqual([]);
      reads.push({ tags, catalog, home });
    }
    // Returning 900 extra catalog rows must not amplify into repeated full reads.
    for (const route of ['catalog', 'home'] as const) {
      expect(reads[1][route].rows_read - reads[0][route].rows_read, route).toBeLessThanOrEqual(1100);
    }
  }, 180_000);
});

describe('Popular tag latest-page guard', () => {
  it('stops at a full page instead of materializing every tag member', async () => {
    for (const n of [100, 1000]) {
      await resetDb();
      await seed(n, 5 * n, 10 * n, 40 * n, n);
      await env.DB.prepare("INSERT INTO tags (slug, name, created_at) VALUES ('budget-dense', 'budget-dense', '2026-11-10T00:00:00Z')").run();
      await env.DB.prepare("INSERT INTO post_tags (post_number, tag_slug) SELECT number, 'budget-dense' FROM posts").run();
      await recount();
      for (const before of [0, Math.floor(5 * n / 2)]) {
        const path = `/v1/posts?tag=budget-dense&limit=20${before ? `&before=${before}` : ''}`;
        const m = await measurePublicRead(path);
        const expected = Array.from({ length: 5 * n }, (_, i) => 5 * n - i)
          .filter(x => x % 50 !== 0 && (!before || x < before)).slice(0, 20);
        expect(m.status).toBe(200);
        expect(m.items!.map(x => x.number)).toEqual(expected);
        expect(m.queries).toBeLessThanOrEqual(2);
        expect(m.rows_read).toBeLessThanOrEqual(600);
        expect(m.rows_written).toBe(0);
        expect(await fullScans(m)).toEqual([]);
      }
    }
  }, 180_000);
});
