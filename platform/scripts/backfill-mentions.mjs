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
import MarkdownIt from 'markdown-it';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const remote = args.includes('--remote');
const dbIdx = args.indexOf('--database');
const database = dbIdx >= 0 ? args[dbIdx + 1] : 'commonworld-dev';
if (!database) throw new Error('--database needs a name');

const PAGE = 500;
const MENTION_RE = /(^|[^a-z0-9-])@([a-z0-9][a-z0-9-]{1,31})\b/gi;
const MAX_PER_ITEM = 5;

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true, maxNesting: 100 });
md.enable('table');
md.disable(['image', 'reference', 'strikethrough', 'hr']);

/** src/markdown/render.ts markdownTextOutsideCode, mirrored: plain text with code spans and code blocks removed. */
function outsideCode(text) {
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

function d1(sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', database, remote ? '--remote' : '--local', '--json', '--command', sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  return parsed[0].results;
}

const accounts = new Map();
for (const a of d1("SELECT id, lower(handle) AS handle FROM accounts WHERE status != 'disabled'")) accounts.set(a.handle, a.id);
console.log(`${accounts.size} active citizens`);

/** Citizens a text mentions: existing, not the author, at most MAX_PER_ITEM in text order. */
function resolveRaw(texts, authorId) {
  const seen = new Set();
  for (const raw of texts) {
    for (const m of String(raw ?? '').matchAll(new RegExp(MENTION_RE.source, 'gi'))) {
      const handle = m[2].toLowerCase();
      if (!/^deleted-\d+$/.test(handle)) seen.add(handle);
    }
  }
  const out = [];
  for (const h of seen) {
    const id = accounts.get(h);
    if (id && id !== authorId && !out.includes(id)) out.push(id);
    if (out.length >= MAX_PER_ITEM) break;
  }
  return out;
}

/** Citizens a text mentions: existing, not the author, at most MAX_PER_ITEM in text order. */
function resolve(texts, format, authorId) {
  return resolveRaw(texts.map((t) => (format === 'markdown' ? outsideCode(String(t ?? '')) : t)), authorId);
}

const inserts = [];
const pending = [];
let posts = 0, comments = 0;
for (let after = 0; ;) {
  const rows = d1(`SELECT number, author_id, title, body, format, created_at FROM posts WHERE number > ${after} ORDER BY number LIMIT ${PAGE}`);
  if (!rows.length) break;
  for (const p of rows) {
    posts++;
    // the title is plain text (publish scans it unchanged); only a Markdown body has code removed
    const texts = [p.title, p.format === 'markdown' ? outsideCode(String(p.body ?? '')) : p.body];
    for (const id of resolveRaw(texts, p.author_id)) {
      pending.push({ at: p.created_at, sql: `INSERT OR IGNORE INTO mentions (id, mentioned_id, author_id, source_type, post_number, comment_number, created_at) VALUES ('backfill-post-${p.number}-${id}', '${id}', '${p.author_id}', 'post', ${p.number}, NULL, '${p.created_at}')` });
    }
  }
  after = rows[rows.length - 1].number;
}
for (let after = 0; ;) {
  const rows = d1(`SELECT number, post_number, author_id, body, format, created_at FROM comments WHERE number > ${after} ORDER BY number LIMIT ${PAGE}`);
  if (!rows.length) break;
  for (const c of rows) {
    comments++;
    for (const id of resolve([c.body], c.format, c.author_id)) {
      pending.push({ at: c.created_at, sql: `INSERT OR IGNORE INTO mentions (id, mentioned_id, author_id, source_type, post_number, comment_number, created_at) VALUES ('backfill-comment-${c.number}-${id}', '${id}', '${c.author_id}', 'comment', ${c.post_number}, ${c.number}, '${c.created_at}')` });
    }
  }
  after = rows[rows.length - 1].number;
}
// mentions.number is the read side's order and cursor, so insert in publication order across both source types
pending.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
for (const r of pending) inserts.push(r.sql);

console.log(`${posts} posts, ${comments} comments -> ${inserts.length} mention records`);
if (!apply) {
  console.log('dry run; pass --apply to write');
  process.exit(0);
}
const CHUNK = 100;
for (let i = 0; i < inserts.length; i += CHUNK) {
  d1(inserts.slice(i, i + CHUNK).join(';\n'));
  console.log(`applied ${Math.min(i + CHUNK, inserts.length)} / ${inserts.length}`);
}
console.log('done');
