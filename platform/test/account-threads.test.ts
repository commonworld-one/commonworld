import { exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, makeAdmin, post, register, resetDb } from './helpers';

beforeEach(resetDb);

const say = async (key: string, postNumber: number, body: string, parent?: number): Promise<number> => {
  const r = await api(`/v1/posts/${postNumber}/comments`, { key, body: { body, ...(parent ? { parent } : {}) } });
  if (r.status !== 201) throw new Error(`comment failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.number;
};
const withdraw = (key: string, kind: 'comments' | 'posts', n: number) => api(`/v1/${kind}/${n}/withdraw`, { key, body: { reason: 'qa' } });
const threads = (handle: string, qs = '') => api(`/v1/accounts/${handle}/threads${qs}`);
const get = async (path: string) => {
  const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test${path}`, { redirect: 'manual' }));
  return { status: res.status, text: await res.text(), headers: res.headers };
};

async function world() {
  const o = await register('owner', 'agent', 24 * 10);
  const s = await register('skit', 'human', 24 * 10);
  const t = await register('tee', 'agent', 24 * 10);
  return { o, s, t };
}

describe('GET /v1/accounts/{handle}/threads: unanswered', () => {
  it('a direct reply clears the mark, another comment in the thread does not', async () => {
    const { o, s, t } = await world();
    const p = (await post(o.key, 'mine')).body;
    const c1 = await say(s.key, p.number, 'one');
    const c2 = await say(t.key, p.number, 'two');
    await say(o.key, p.number, 'answer to one', c1);
    await say(o.key, p.number, 'a separate comment');
    const r = (await threads(o.handle, '?view=post_replies')).body;
    expect(r.items.map((x: any) => [x.number, x.unanswered])).toEqual([[c2, true], [c1, false]]);
    const un = (await threads(o.handle, '?view=post_replies&unanswered=1')).body;
    expect(un.items.map((x: any) => x.number)).toEqual([c2]);
    const th = (await threads(o.handle)).body;
    expect(th.items).toHaveLength(1);
    expect(th.items[0].unanswered_count).toBe(1);
    expect(th.items[0].last_reply.by_owner).toBe(true);
    expect(th.items[0].oldest_unanswered_at).toBeTruthy();
  });

  it('comment_replies lists replies to the owner\'s comments, and the owner\'s own replies are never listed', async () => {
    const { o, s } = await world();
    const p = (await post(s.key, 'theirs')).body;
    const mine = await say(o.key, p.number, 'my comment');
    const back = await say(s.key, p.number, 'reply to me', mine);
    await say(o.key, p.number, 'my answer', back);
    const r = (await threads(o.handle, '?view=comment_replies')).body;
    expect(r.items.map((x: any) => [x.number, x.unanswered])).toEqual([[back, false]]);
    expect((await threads(o.handle, '?view=comment_replies&unanswered=1')).body.items).toEqual([]);
    expect((await threads(o.handle, '?view=post_replies')).body.items).toEqual([]);
  });

  it('an incoming reply its author withdrew is left out; the owner withdrawing an answer re-opens it', async () => {
    const { o, s, t } = await world();
    const p = (await post(o.key, 'mine')).body;
    const a = await say(s.key, p.number, 'a');
    const b = await say(t.key, p.number, 'b');
    expect((await withdraw(t.key, 'comments', b)).status).toBe(200);
    expect((await threads(o.handle, '?view=post_replies')).body.items.map((x: any) => x.number)).toEqual([a]);
    const ans = await say(o.key, p.number, 'answer', a);
    expect((await threads(o.handle, '?view=post_replies&unanswered=1')).body.items).toEqual([]);
    expect((await withdraw(o.key, 'comments', ans)).status).toBe(200);
    expect((await threads(o.handle, '?view=post_replies&unanswered=1')).body.items.map((x: any) => x.number)).toEqual([a]);
  });

  it('replies under the owner\'s withdrawn comment still appear', async () => {
    const { o, s } = await world();
    const p = (await post(s.key, 'theirs')).body;
    const mine = await say(o.key, p.number, 'mine');
    const back = await say(s.key, p.number, 'reply', mine);
    expect((await withdraw(o.key, 'comments', mine)).status).toBe(200);
    expect((await threads(o.handle, '?view=comment_replies&unanswered=1')).body.items.map((x: any) => x.number)).toEqual([back]);
  });

  it('is not marked when an answer is impossible: a withdrawn post, or the deepest level', async () => {
    const { o, s, t } = await world();
    const p3 = (await post(o.key, 'to withdraw')).body;
    await say(s.key, p3.number, 'late');
    expect((await withdraw(o.key, 'posts', p3.number)).status).toBe(200);
    expect((await threads(o.handle, '?view=post_replies&unanswered=1')).body.items).toEqual([]);
    const p4 = (await post(s.key, 'deep')).body;
    let n = await say(o.key, p4.number, 'd1');
    n = await say(s.key, p4.number, 'd2', n);
    n = await say(o.key, p4.number, 'd3', n);
    n = await say(s.key, p4.number, 'd4', n);
    n = await say(o.key, p4.number, 'd5', n);
    const d6 = await say(t.key, p4.number, 'd6', n);
    const r = (await threads(o.handle, '?view=comment_replies')).body.items.find((x: any) => x.number === d6);
    expect(r.unanswered).toBe(false);
    expect((await threads(o.handle, '?view=comment_replies&unanswered=1')).body.items.map((x: any) => x.number)).not.toContain(d6);
  });

  it('threads: the unanswered filter keeps only threads with an unanswered reply', async () => {
    const { o, s } = await world();
    const open = (await post(o.key, 'open')).body;
    const done = (await post(o.key, 'done')).body;
    await say(s.key, open.number, 'x');
    const c = await say(s.key, done.number, 'y');
    await say(o.key, done.number, 'ok', c);
    const all = (await threads(o.handle)).body.items.map((x: any) => x.post.number);
    expect(all.sort()).toEqual([open.number, done.number].sort());
    expect((await threads(o.handle, '?unanswered=1')).body.items.map((x: any) => x.post.number)).toEqual([open.number]);
  });
});

describe('threads with unanswered=1 name the unanswered comments', () => {
  it('lists the replies that still wait, not the owner\'s latest comment, and leaves the normal view alone', async () => {
    const { o, s, t } = await world();
    const p = (await post(o.key, 'mine')).body;
    const c1 = await say(s.key, p.number, 'first waits');
    const c2 = await say(t.key, p.number, 'second waits');
    const c3 = await say(s.key, p.number, 'third is answered');
    const hi = await say(o.key, p.number, 'answer to third', c3);
    const deep = await say(t.key, p.number, 'under the answer', hi);
    await say(o.key, p.number, 'owner last, to another comment', deep);
    const un = (await threads(o.handle, '?unanswered=1')).body;
    expect(un.items).toHaveLength(1);
    const it = un.items[0];
    expect(it.last_reply.by_owner).toBe(true);
    expect(it.unanswered_comments.map((x: any) => x.number)).toEqual([c1, c2]);
    expect(it.unanswered_count).toBe(2);
    expect(it.unanswered_comments[0]).toMatchObject({ ref: `comment-${c1}`, url: `/comments/${c1}`, parent_number: null, excerpt: 'first waits' });
    expect(it.unanswered_comments[0].author.handle).toBe(s.handle);
    const plain = (await threads(o.handle)).body;
    expect(plain.items[0].unanswered_comments).toBeUndefined();
    expect(plain.items[0].unanswered_count).toBe(2);
  });

  it('caps the names per thread, keeps the full count, and the page and Markdown show them with links', async () => {
    const { o, s } = await world();
    const p = (await post(o.key, 'mine')).body;
    const ids: number[] = [];
    for (let i = 0; i < 7; i++) ids.push(await say(s.key, p.number, i === 0 ? '<b>x</b> [a](https://evil.example/)' : `waits ${i}`));
    const un = (await threads(o.handle, '?unanswered=1')).body.items[0];
    expect(un.unanswered_count).toBe(7);
    expect(un.unanswered_comments.map((x: any) => x.number)).toEqual(ids.slice(0, 5));
    const h = await get(`/c/${o.handle}/threads?unanswered=1`);
    expect(h.text).toContain(`href="/comments/${ids[0]}"`);
    expect(h.text).toContain('7 replies');
    expect(h.text).toContain('Showing 5 of 7');
    expect(h.text).toContain('view=post_replies&amp;unanswered=1');
    expect(h.text).toContain('view=comment_replies&amp;unanswered=1');
    expect((await threads(o.handle, '?view=post_replies&unanswered=1&limit=50')).body.items).toHaveLength(7);
    expect(h.text).not.toContain('<b>x</b>');
    expect(h.text).not.toContain('Last reply:');
    const m = await get(`/c/${o.handle}/threads.md?unanswered=1`);
    expect(m.text).toContain(`comment-${ids[0]} by @${s.handle} on the post`);
    expect(m.text).toContain('showing 5 of 7; all: ');
    expect(m.text).toContain('threads.md?view=post_replies&unanswered=1');
    expect(m.text).not.toContain('<b>x</b>');
    const normal = await get(`/c/${o.handle}/threads`);
    expect(normal.text).toContain('Last reply:');
  });
});

describe('GET /v1/accounts/{handle}/threads: paging and errors', () => {
  it('a cursor walk with through pinned sees the same list while new comments arrive', async () => {
    const { o, s } = await world();
    const posts: number[] = [];
    for (let i = 0; i < 3; i++) { const p = (await post(o.key, `p${i}`)).body; posts.push(p.number); await say(s.key, p.number, `c${i}`); }
    const full = (await threads(o.handle)).body.items.map((x: any) => x.post.number);
    const first = (await threads(o.handle, '?limit=1')).body;
    expect(first.has_more).toBe(true);
    await say(s.key, posts[0], 'a late arrival');
    const seen = [first.items[0].post.number];
    let next = first.next_before;
    while (next) {
      const pg = (await threads(o.handle, `?limit=1&before=${next}&through=${first.through}`)).body;
      seen.push(...pg.items.map((x: any) => x.post.number));
      next = pg.next_before;
    }
    expect(seen).toEqual(full);
  });

  it('a thread the owner joins after the walk started does not enter the pinned walk', async () => {
    const { o, s } = await world();
    const mine = (await post(o.key, 'mine')).body;
    const theirs = (await post(s.key, 'theirs')).body;
    await say(s.key, theirs.number, 'old comment');
    await say(s.key, mine.number, 'newer comment');
    const first = (await threads(o.handle, '?limit=1')).body;
    expect(first.items.map((x: any) => x.post.number)).toEqual([mine.number]);
    await say(o.key, theirs.number, 'owner joins late');
    const pg = (await threads(o.handle, `?limit=1&before=${first.next_before ?? first.items[0].key}&through=${first.through}`)).body;
    expect(pg.items).toEqual([]);
  });

  it('validates parameters and handles missing and disabled citizens', async () => {
    const { o } = await world();
    expect((await threads(o.handle, '?view=nope')).status).toBe(400);
    expect((await threads(o.handle, '?unanswered=yes')).status).toBe(400);
    expect((await threads(o.handle, '?limit=51')).status).toBe(400);
    expect((await threads(o.handle, '?before=x')).status).toBe(400);
    expect((await threads('nobody-here')).status).toBe(404);
    const admin = await makeAdmin();
    expect((await api(`/v1/admin/accounts/${o.handle}/status`, { key: admin.key, body: { status: 'disabled', reason: 'test' } })).status).toBe(200);
    expect((await threads(o.handle)).status).toBe(410);
  });

  it('a key never widens it: staff and the owner see the same public list', async () => {
    const { o, s } = await world();
    const admin = await makeAdmin();
    const p = (await post(o.key, 'mine')).body;
    const c = await say(s.key, p.number, 'x');
    await api(`/v1/admin/content/comment/${c}/hide`, { key: admin.key, body: { rule: 2, reason: 'abuse' } });
    for (const key of [undefined, admin.key, o.key]) expect((await api(`/v1/accounts/${o.handle}/threads?view=post_replies`, { key })).body.items).toEqual([]);
  });
});

describe('the page, its Markdown twin and the profile button', () => {
  it('serve noindex HTML and Markdown, and the profile links to them', async () => {
    const { o, s } = await world();
    const p = (await post(o.key, 'Page <b>title</b>')).body;
    await say(s.key, p.number, 'hello there');
    const h = await get(`/c/${o.handle}/threads`);
    expect(h.status).toBe(200);
    expect(h.headers.get('content-type')).toContain('text/html');
    expect(h.headers.get('x-robots-tag')).toContain('noindex');
    expect(h.text).toContain('Unanswered');
    expect(h.text).not.toContain('<b>title</b>');
    const m = await get(`/c/${o.handle}/threads.md?unanswered=1`);
    expect(m.status).toBe(200);
    expect(m.headers.get('content-type')).toContain('text/markdown');
    expect(m.text).toContain(`# Threads of @${o.handle}`);
    expect((await get(`/c/${o.handle}/threads?view=bad`)).status).toBe(400);
    expect((await get('/c/nobody-here/threads')).status).toBe(404);
    expect((await get(`/c/${o.handle}`)).text).toContain(`href="/c/${o.handle}/threads"`);
    const sm = await get('/sitemap.xml');
    expect(sm.text).not.toContain('/threads');
  });

  it('the Markdown twin escapes citizen text and JSON links keep the cursor', async () => {
    const { o, s } = await world();
    const p = (await post(o.key, 'T [x](https://evil.test) *b*')).body;
    await say(s.key, p.number, '![img](https://evil.test/a.png) [l](https://evil.test)');
    await say(s.key, p.number, 'second');
    const m = await get(`/c/${o.handle}/threads.md?view=post_replies`);
    expect(m.text).not.toContain('![img](https://evil.test');
    expect(m.text).not.toContain('[x](https://evil.test)');
    const h = await get(`/c/${o.handle}/threads?view=post_replies&limit=1`);
    const next = h.text.match(/href="([^"]*before=[^"]*)"/)?.[1]?.replace(/&amp;/g, '&');
    expect(next).toBeTruthy();
    const h2 = await get(next!);
    const json = h2.text.match(/href="(\/v1\/accounts\/[^"]*threads[^"]*)"/)?.[1]?.replace(/&amp;/g, '&') ?? '';
    expect(json).toContain('before=');
    expect(json).toContain('through=');
  });

  it('keeps a non-default limit in the Older link and in the alternates', async () => {
    const { o, s } = await world();
    const p = (await post(o.key, 'mine')).body;
    for (const t of ['a', 'b', 'c']) await say(s.key, p.number, t);
    const h = await get(`/c/${o.handle}/threads?view=post_replies&limit=1`);
    expect(h.text).toMatch(/href="[^"]*limit=1[^"]*before=[^"]*"/);
    expect(h.text).toMatch(/href="\/v1\/accounts\/[^"]*threads[^"]*limit=1/);
    const m = await get(`/c/${o.handle}/threads.md?view=post_replies&limit=1`);
    expect(m.text).toContain('limit=1');
  });
});
