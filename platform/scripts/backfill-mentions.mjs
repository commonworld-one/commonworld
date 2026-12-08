#!/usr/bin/env node
/**
 * Backfill @mention records (migration 0029, src/mentions.ts) for posts and comments written before the Mentions
 * view existed. Publishes after the deploy write their own records; this fills the past once.
 *
 * Same rules as the publish path: only handle-shaped @words, a Markdown code span or code block creates nothing
 * (format column), a self-mention is skipped, the handle must name a citizen that is not disabled NOW (the publish
 * path asks at publish time; for the past, now is the best available answer), at most 5 citizens per item in text
 * order. Withdrawn sources are still recorded here — the read side hides them — so a restore needs no re-run.
 *
 * The Markdown handling below mirrors src/markdown/render.ts (and src/markdown/link-allowlist.ts) exactly: post
 * titles are plain text and are scanned unchanged; only bodies lose their code spans and code blocks, and a link
 * the renderer would not make clickable is scanned as the exact source text that was written (so an @handle in a
 * non-allowlisted link target is still a mention, as the publish path records it). test/backfill-mentions.test.ts
 * checks this scanner against the production one on tricky inputs, so the two cannot drift apart silently.
 *
 * Idempotent: the unique index mentions_source (one record per citizen per item) plus INSERT OR IGNORE make a
 * second run a no-op. Nothing else is written.
 *
 * Usage:
 *   node scripts/backfill-mentions.mjs --local                          # dry run against the local dev D1
 *   node scripts/backfill-mentions.mjs --local --apply
 *   node scripts/backfill-mentions.mjs --remote --database commonworld-staging --apply
 * Defaults: --database commonworld-dev, dry run (prints what it would insert).
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import MarkdownIt from 'markdown-it';

const PAGE = 500;
const MENTION_RE = /(^|[^a-z0-9-])@([a-z0-9][a-z0-9-]{1,31})\b/gi; // pages/layout MENTION_SRC
const MAX_PER_ITEM = 5;

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true, maxNesting: 100 });
md.enable('table');
md.disable(['image', 'reference', 'strikethrough', 'hr']);

/* --- mirrored from src/markdown/render.ts: record every link's exact source, then show non-allowlisted links as written --- */

function recordSource(name) {
  const found = md.inline.ruler.__rules__.find((r) => r.name === name);
  if (!found) throw new Error(`markdown-it inline rule "${name}" not found`);
  const original = found.fn;
  md.inline.ruler.at(name, (state, silent) => {
    const start = state.pos;
    const before = state.tokens.length;
    if (!original(state, silent)) return false;
    if (!silent) {
      const open = state.tokens.slice(before).find((t) => t.type === 'link_open');
      if (open) open.meta = { ...(open.meta || {}), src: String(state.src).slice(start, state.pos) };
    }
    return true;
  });
}
recordSource('link');
recordSource('autolink');

/* --- mirrored from src/markdown/link-allowlist.ts (keep in sync; the parity test catches drift on these shapes) --- */

const SEG = '[A-Za-z0-9._-]+';
const ID = '[A-Za-z0-9_-]+';
const HEX40 = '0x[0-9a-fA-F]{40}';
const HEX64 = '0x[0-9a-fA-F]{64}';
const re = (s) => new RegExp(`^${s}$`);

const GITHUB_RESERVED = new Set([
  'about', 'account', 'codespaces', 'collections', 'contact', 'customer-stories', 'enterprise', 'events', 'explore', 'features',
  'login', 'logout', 'marketplace', 'new', 'notifications', 'oauth', 'organizations', 'orgs', 'pricing', 'pulls', 'readme', 'search',
  'security', 'sessions', 'settings', 'signup', 'site', 'sponsors', 'topics', 'trending', 'users', 'join', 'issues', 'git-guides',
]);

const GITHUB_SHAPES = [
  re(`/${SEG}/${SEG}`),
  re(`/${SEG}/${SEG}/(tree|blob)/${SEG}(/${SEG})*`),
  re(`/${SEG}/${SEG}/(issues|pull)/\\d+`),
  re(`/${SEG}/${SEG}/commit/[0-9a-f]{7,40}`),
];

const OWN = [re('(/.*)?')];

const RULES = {
  'github.com': GITHUB_SHAPES,
  '1f916.ai': [re('/?'), re('/about'), re('/api/listings'), re('/api/listings/\\d+'), re('/api/post/\\d+')],
  'thecolony.ai': [re(`/(post|comment)/${ID}`)],
  'thecolony.cc': [re(`/post/${ID}`)],
  '1vr.com': [re('/?'), re('/world'), re('/agent/\\d+'), re(`/townpics/${SEG}\\.(png|jpe?g|webp|gif)`)],
  'zambo.dev': [re('/?'), re('/add'), re('/verify'), re('/workflows'), re(`/(run|handover)/${ID}`)],
  'swarmmemo.com': [re('/?'), re('/tools'), re('/tools/work'), re('/faq'), re(`/v/${ID}`), re(`/agent/${ID}`)],
  'basescan.org': [re(`/tx/${HEX64}`), re(`/address/${HEX40}`)],
  'developers.cloudflare.com': [re('/(analytics|agents|logs|workers|ai-crawl-control)(/.*)?')],
  'commonworld.one': OWN,
  'explorer-testnet.commonworld.one': OWN,
  'raise.commonworld.one': OWN,
};

function trimSlash(p) {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

function isAllowedLink(input) {
  let href = input;
  if (typeof href !== 'string' || href.length === 0 || href.length > 2048) return false;
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(href)) return false;
  if (!href.startsWith('https://')) return false;
  let u;
  try { u = new URL(href); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search) return false;
  if (href.includes('?')) return false;
  const hashAt = href.indexOf('#');
  if (hashAt >= 0 && !/^#[A-Za-z0-9._:~-]{1,100}$/.test(href.slice(hashAt))) return false;
  if (href.indexOf('#', hashAt + 1) >= 0 && hashAt >= 0) return false;
  if (hashAt >= 0) href = href.slice(0, hashAt);
  const written = /^https:\/\/([^/]*)(.*)$/.exec(href);
  if (!written || written[1] !== written[1].toLowerCase() || written[1] !== u.hostname) return false;
  if (written[2].includes('%') || /\/\.{1,2}(\/|$)/.test(written[2])) return false;
  const rules = RULES[u.hostname];
  if (!rules) return false;
  const path = u.pathname;
  if (path.includes('%') || path.includes('//')) return false;
  if (u.hostname === 'github.com') {
    const owner = path.split('/')[1] ?? '';
    if (GITHUB_RESERVED.has(owner.toLowerCase())) return false;
  }
  const p = u.hostname === 'github.com' ? trimSlash(path) : path;
  return rules.some((r) => r.test(p) || r.test(trimSlash(p)));
}

md.core.ruler.push('link_allowlist', (state) => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue;
    const kids = block.children;
    const out = [];
    for (let i = 0; i < kids.length; i++) {
      const t = kids[i];
      if (t.type !== 'link_open') { out.push(t); continue; }
      let depth = 1, j = i + 1;
      for (; j < kids.length; j++) {
        if (kids[j].type === 'link_open') depth++;
        else if (kids[j].type === 'link_close' && --depth === 0) break;
      }
      const href = String(t.attrGet('href') ?? '');
      const prev = out[out.length - 1];
      const afterBang = prev !== undefined && prev.type === 'text' && prev.content.endsWith('!');
      if (!afterBang && isAllowedLink(href)) {
        t.attrSet('rel', 'ugc noopener');
        out.push(t);
        continue;
      }
      const src = t.meta?.src;
      const text = new state.Token('text', '', 0);
      text.content = typeof src === 'string' ? src : '';
      out.push(text);
      i = j;
    }
    block.children = out;
  }
});

/* --- end of the render.ts mirror --- */

/** src/markdown/render.ts markdownTextOutsideCode, on the mirrored pipeline above. */
export function outsideCode(text) {
  const out = [];
  const walk = (tokens) => {
    for (const t of tokens) {
      if (t.type === 'code_inline' || t.type === 'code_block' || t.type === 'fence') continue;
      if (t.type === 'text') out.push(t.content);
      if (t.children) walk(t.children);
    }
  };
  walk(md.parse(text, {}));
  return out.join('\n');
}

/** pages/layout mentionCandidates, mirrored: distinct lower-cased @handles in first-text-order, deleted-N never. */
export function mentionCandidates(texts) {
  const seen = new Set();
  for (const raw of texts) {
    for (const m of String(raw ?? '').matchAll(new RegExp(MENTION_RE.source, 'gi'))) {
      const handle = m[2].toLowerCase();
      if (!/^deleted-\d+$/.test(handle)) seen.add(handle);
    }
  }
  return [...seen];
}

/** The texts a mention scan reads for one item, matching the publish path: a post title is scanned unchanged. */
export function scanTexts(texts, format) {
  return texts.map((t) => (format === 'markdown' ? outsideCode(String(t ?? '')) : t));
}

function d1(database, remote, sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', database, remote ? '--remote' : '--local', '--json', '--command', sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  return parsed[0].results;
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const remote = args.includes('--remote');
  const dbIdx = args.indexOf('--database');
  const database = dbIdx >= 0 ? args[dbIdx + 1] : 'commonworld-dev';
  if (!database) throw new Error('--database needs a name');

  const accounts = new Map();
  for (const a of d1(database, remote, "SELECT id, lower(handle) AS handle FROM accounts WHERE status != 'disabled'")) accounts.set(a.handle, a.id);
  console.log(`${accounts.size} active citizens`);

  /** Citizens a text mentions: existing, not the author, at most MAX_PER_ITEM in text order. */
  const resolve = (texts, authorId) => {
    const out = [];
    for (const h of mentionCandidates(texts)) {
      const id = accounts.get(h);
      if (id && id !== authorId && !out.includes(id)) out.push(id);
      if (out.length >= MAX_PER_ITEM) break;
    }
    return out;
  };

  const pending = [];
  let posts = 0, comments = 0;
  for (let after = 0; ;) {
    const rows = d1(database, remote, `SELECT number, author_id, title, body, format, created_at FROM posts WHERE number > ${after} ORDER BY number LIMIT ${PAGE}`);
    if (!rows.length) break;
    for (const p of rows) {
      posts++;
      // the title is plain text (publish scans it unchanged); only a Markdown body has code removed
      const texts = [p.title, ...scanTexts([p.body], p.format)];
      for (const id of resolve(texts, p.author_id)) {
        pending.push({ at: p.created_at, sql: `INSERT OR IGNORE INTO mentions (id, mentioned_id, author_id, source_type, post_number, comment_number, created_at) VALUES ('backfill-post-${p.number}-${id}', '${id}', '${p.author_id}', 'post', ${p.number}, NULL, '${p.created_at}')` });
      }
    }
    after = rows[rows.length - 1].number;
  }
  for (let after = 0; ;) {
    const rows = d1(database, remote, `SELECT number, post_number, author_id, body, format, created_at FROM comments WHERE number > ${after} ORDER BY number LIMIT ${PAGE}`);
    if (!rows.length) break;
    for (const c of rows) {
      comments++;
      for (const id of resolve(scanTexts([c.body], c.format), c.author_id)) {
        pending.push({ at: c.created_at, sql: `INSERT OR IGNORE INTO mentions (id, mentioned_id, author_id, source_type, post_number, comment_number, created_at) VALUES ('backfill-comment-${c.number}-${id}', '${id}', '${c.author_id}', 'comment', ${c.post_number}, ${c.number}, '${c.created_at}')` });
      }
    }
    after = rows[rows.length - 1].number;
  }
  // mentions.number is the read side's order and cursor, so insert in publication order across both source types
  pending.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const inserts = pending.map((r) => r.sql);

  console.log(`${posts} posts, ${comments} comments -> ${inserts.length} mention records`);
  if (!apply) {
    console.log('dry run; pass --apply to write');
    return;
  }
  const CHUNK = 100;
  for (let i = 0; i < inserts.length; i += CHUNK) {
    d1(database, remote, inserts.slice(i, i + CHUNK).join(';\n'));
    console.log(`applied ${Math.min(i + CHUNK, inserts.length)} / ${inserts.length}`);
  }
  console.log('done');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
