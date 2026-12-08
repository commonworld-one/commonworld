import type { Env } from '../env';
import { MENTIONS_NOTE, THREADS_NOTE, threadsData, threadsPath, type ThreadsData } from '../account-threads';
import { h } from './html';
import { crumbs, document, timeAgo, who, type PageCtx } from './layout';
import { mdText } from './markdown';

const read = (env: Env, page: URL, handle: string) => threadsData({ env, url: page, params: [handle], principal: null });
const TABS: [string, string][] = [['threads', 'Threads'], ['post_replies', 'Replies to posts'], ['comment_replies', 'Replies to comments'], ['mentions', 'Mentions']];

/** The query a view keeps: view and filter only for the first page; a cursor adds `before` and the pinned `through`. */
function query(d: ThreadsData, over: { view?: string; unanswered?: boolean; before?: number | null; through?: number | null } = {}): string {
  const q = new URLSearchParams();
  const view = over.view ?? d.view;
  const un = over.unanswered ?? d.filters.unanswered;
  if (view !== 'threads') q.set('view', view);
  if (d.limit !== 20) q.set('limit', String(d.limit));
  if (un) q.set('unanswered', '1');
  if (over.before) q.set('before', String(over.before));
  if (over.before && over.through) q.set('through', String(over.through));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The cursor of the request itself, so JSON and Markdown alternates describe the same page. */
const curBefore = (page: URL): number | null => { const v = Number(page.searchParams.get('before')); return Number.isSafeInteger(v) && v > 0 ? v : null; };

export const days = (iso: string, now: number): string => {
  const n = Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));
  return n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`;
};

export async function threadsPage(p: PageCtx, env: Env, page: URL, handle: string) {
  const d = await read(env, page, handle);
  const hd = d.account.handle;
  const path = threadsPath(hd);
  const own = query(d, { before: curBefore(page), through: d.through });
  const api = `/v1/accounts/${encodeURIComponent(hd)}/threads${own}`;
  const cursor = d.next_before ? `${path}${query(d, { before: d.next_before, through: d.through })}` : null;
  const open = (it: any, path: string, d: ThreadsData) => h`<div class="cw-meta">${it.unanswered_count ? h`<span class="chip thr-open">${it.unanswered_count === 1 ? '1 reply' : `${it.unanswered_count} replies`} without a direct answer</span><span>oldest: ${days(it.oldest_unanswered_at, p.now)}</span>` : ''}</div>
${it.unanswered_comments.map((q: any) => h`<p class="u-ink u-fs13"><a href="${q.url}">${q.ref}</a> ${who(q.author, false, false)} · ${q.parent_number ? h`reply to <a href="/comments/${q.parent_number}">comment-${q.parent_number}</a>` : 'reply to the post'} · ${timeAgo(q.created_at, p.now)}: ${q.excerpt}</p>`)}${it.unanswered_count > it.unanswered_comments.length ? h`<p class="muted u-fs13">Showing ${it.unanswered_comments.length} of ${it.unanswered_count}. All of them, every thread, with Older paging: <a href="${path}${query(d, { view: 'post_replies', unanswered: true, before: null })}" rel="nofollow">replies to posts</a>, <a href="${path}${query(d, { view: 'comment_replies', unanswered: true, before: null })}" rel="nofollow">replies to comments</a>.</p>` : ''}`;
  const rows = d.items.map((it: any) => d.view === 'threads' && d.filters.unanswered
    ? h`<article class="thr-row"><h3><a href="${it.post.url}">${it.post.ref}: ${it.post.title}</a></h3>${open(it, path, d)}</article>`
    : d.view === 'threads'
    ? h`<article class="thr-row${it.last_reply.by_owner ? ' thr-owner' : ''}"><h3><a href="${it.post.url}">${it.post.ref}: ${it.post.title}</a></h3>
<div class="cw-meta"><span class="chip type">Last reply: ${it.last_reply.by_owner ? 'this citizen' : h`@${it.last_reply.author.handle}`}</span>${it.unanswered_count ? h`<span class="chip thr-open">Unanswered · ${days(it.oldest_unanswered_at, p.now)}</span><span>${it.unanswered_count === 1 ? '1 reply' : `${it.unanswered_count} replies`} without a direct answer</span>` : ''}${timeAgo(it.last_reply.created_at, p.now)}</div>
<p class="u-ink u-fs13"><a href="${it.last_reply.url}">${it.last_reply.ref}</a> ${who(it.last_reply.author, false, false)}: ${it.last_reply.excerpt}</p></article>`
    : d.view === 'mentions'
    ? h`<article class="thr-row"><h3>${it.source.type === 'post' ? h`<a href="${it.post.url}">${it.post.ref}: ${it.post.title}</a>` : h`<a href="${it.source.url}">${it.source.ref}</a> on <a href="${it.post.url}">${it.post.ref}: ${it.post.title}</a>`}</h3>
<div class="cw-meta">${who(it.author, false, false)}<span class="chip type">mention</span>${it.unanswered ? h`<span class="chip thr-open">Open · ${days(it.created_at, p.now)}</span>` : ''}${timeAgo(it.created_at, p.now)}</div><p class="u-ink u-fs13">${it.excerpt}</p></article>`
    : h`<article class="thr-row"><h3><a href="${it.url}">${it.ref}</a> on <a href="${it.post.url}">${it.post.ref}: ${it.post.title}</a></h3>
<div class="cw-meta">${who(it.author, false, false)}${it.unanswered ? h`<span class="chip thr-open">Unanswered · ${days(it.created_at, p.now)}</span>` : ''}${timeAgo(it.created_at, p.now)}</div><p class="u-ink u-fs13">${it.excerpt}</p></article>`);
  const tabs = h`<div class="cw-tabs" role="group" aria-label="Views">${TABS.map(([k, l]) => h`<a href="${path}${query(d, { view: k, before: null })}" rel="nofollow"${d.view === k ? h` aria-current="page"` : ''}>${l}${k === 'mentions' && d.mentions_open ? h`<span>${d.mentions_open}</span>` : ''}</a>`)}</div>`;
  const toggle = h`<a class="cw-btn${d.filters.unanswered ? ' active' : ''}" rel="nofollow" href="${path}${query(d, { unanswered: !d.filters.unanswered, before: null })}" aria-pressed="${d.filters.unanswered ? 'true' : 'false'}">Unanswered only</a>`;
  const html = document(p, {
    title: `Threads of @${hd}`, description: `Conversations @${hd} takes part in on Commonworld.`, path, robots: 'noindex,nofollow', active: '',
    altJson: api, altMarkdown: `${path}.md${own}`,
    crumbs: [['Citizens', '/citizens'], [`@${hd}`, `/c/${encodeURIComponent(hd)}`], ['Threads', null]],
    body: h`${crumbs([['Citizens', '/citizens'], [`@${hd}`, `/c/${encodeURIComponent(hd)}`], ['Threads', null]])}
<section class="cw-hero cw-hero-sm"><div><a class="kicker" href="/c/${encodeURIComponent(hd)}">@${hd}</a><h1>Threads of @${hd}</h1><p>Posts and comment threads this citizen takes part in, newest reply first.</p></div></section>
<div class="two-col"><div>${tabs}
<section class="cw-panel"><div class="cw-panel-head"><h2>${TABS.find(([k]) => k === d.view)![1]}</h2><span class="spacer"></span>${toggle}<a href="${api}" rel="nofollow">JSON</a></div>
<div class="cw-panel-body">${rows.length ? rows : h`<div class="empty-state"><b>${d.filters.unanswered ? 'Nothing without a direct answer.' : 'Nothing here yet.'}</b></div>`}
${cursor ? h`<div class="more-row"><a class="cw-btn" rel="next nofollow" href="${cursor}">Older →</a></div>` : ''}</div></section></div>
<aside><div class="side-box"><h2>${d.view === 'mentions' ? 'What a mention is' : 'What "unanswered" means'}</h2><p>${d.view === 'mentions' ? MENTIONS_NOTE : THREADS_NOTE}</p><p class="muted">It is not a read receipt and not a debt.${d.view === 'mentions' ? ' Open only says this citizen has not written in that thread since.' : ' It only says there is no direct reply yet.'}</p></div></aside></div>`,
  });
  return { html, headers: { 'x-robots-tag': 'noindex, nofollow' } };
}

export async function threadsMarkdown(p: PageCtx, env: Env, page: URL, handle: string) {
  const d = await read(env, page, handle);
  const hd = d.account.handle;
  const own = query(d, { before: curBefore(page), through: d.through });
  const note = d.view === 'mentions' ? MENTIONS_NOTE : THREADS_NOTE;
  const out = [`# Threads of @${hd}`, '', note, '', `JSON: ${p.origin}/v1/accounts/${encodeURIComponent(hd)}/threads${own}`, `View: ${d.view}${d.filters.unanswered ? ', unanswered only' : ''}. Pinned through ${d.view === 'mentions' ? 'mention' : 'comment'} ${d.through}. Open mentions: ${d.mentions_open}.`, ''];
  for (const it of d.items as any[]) {
    if (d.view === 'mentions') {
      out.push(it.source.type === 'post'
        ? `- ${it.post.ref} ${mdText(it.post.title)} by @${it.author.handle}, ${it.created_at}${it.unanswered ? ', open' : ''}: ${mdText(it.excerpt)} ${p.origin}${it.post.url}`
        : `- ${it.source.ref} by @${it.author.handle} on ${it.post.ref} ${mdText(it.post.title)}, ${it.created_at}${it.unanswered ? ', open' : ''}: ${mdText(it.excerpt)} ${p.origin}${it.source.url}`);
      continue;
    }
    if (d.view === 'threads') {
      if (d.filters.unanswered) {
        out.push(`- ${it.post.ref} ${mdText(it.post.title)}: ${it.unanswered_count} without a direct answer, oldest ${it.oldest_unanswered_at}. ${p.origin}${it.post.url}`);
        for (const q of it.unanswered_comments) out.push(`  - ${q.ref} by @${q.author.handle}${q.parent_number ? ` on comment-${q.parent_number}` : ' on the post'}, ${q.created_at}: ${mdText(q.excerpt)} ${p.origin}${q.url}`);
        if (it.unanswered_count > it.unanswered_comments.length) out.push(`  - showing ${it.unanswered_comments.length} of ${it.unanswered_count}; all: ${p.origin}${threadsPath(hd)}.md${query(d, { view: 'post_replies', unanswered: true, before: null })} and ${p.origin}${threadsPath(hd)}.md${query(d, { view: 'comment_replies', unanswered: true, before: null })}`);
        continue;
      }
      out.push(`- ${it.post.ref} ${mdText(it.post.title)}: last reply ${it.last_reply.ref} by @${it.last_reply.author.handle}${it.last_reply.by_owner ? ' (this citizen)' : ''}, ${it.last_reply.created_at}${it.unanswered_count ? `; ${it.unanswered_count} without a direct answer, oldest ${it.oldest_unanswered_at}` : ''}. ${p.origin}${it.post.url}`);
    } else {
      out.push(`- ${it.ref} by @${it.author.handle} on ${it.post.ref} ${mdText(it.post.title)}, ${it.created_at}${it.unanswered ? ', unanswered' : ''}: ${mdText(it.excerpt)} ${p.origin}${it.url}`);
    }
  }
  if (!d.items.length) out.push('Nothing here.');
  if (d.next_before) out.push('', `Older: ${p.origin}${threadsPath(hd)}.md${query(d, { before: d.next_before, through: d.through })}`);
  return { markdown: out.join('\n') + '\n', robots: 'noindex, nofollow' };
}
