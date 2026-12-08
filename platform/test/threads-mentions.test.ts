/**
 * Threads Mentions view: @mention records written at publish (src/mentions.ts, migration 0029), read at
 * GET /v1/accounts/{handle}/threads?view=mentions, the page /c/{handle}/threads?view=mentions and its Markdown twin.
 * A mention is open until the mentioned citizen writes any visible comment in that thread; the tab's counter
 * (mentions_open) is separate from the unanswered counters of the three older views.
 */
import { exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, post, register, resetDb, setSetting } from './helpers';

beforeEach(resetDb);

const say = async (key: string, postNumber: number, body: string, parent?: number): Promise<number> => {
  const r = await api(`/v1/posts/${postNumber}/comments`, { key, body: { body, ...(parent ? { parent } : {}) } });
  if (r.status !== 201) throw new Error(`comment failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.number;
};
const withdraw = (key: string, kind: 'comments' | 'posts', n: number) => api(`/v1/${kind}/${n}/withdraw`, { key, body: { reason: 'qa' } });
const threads = (handle: string, qs = '') => api(`/v1/accounts/${handle}/threads${qs}`);
const mentions = (handle: string, qs = '') => threads(handle, `?view=mentions${qs}`);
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

describe('GET /v1/accounts/{handle}/threads?view=mentions', () => {
  it('a comment mention is listed and stays open until the citizen writes anywhere in that thread', async () => {
    const { o, s, t } = await world();
    const p = (await post(s.key, 'theirs')).body;
    const c = await say(t.key, p.number, `hey @${o.handle}, what do you think?`);
    const r = (await mentions(o.handle)).body;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      source: { type: 'comment', ref: `comment-${c}`, url: `/comments/${c}` },
      post: { number: p.number }, unanswered: true,
    });
    expect(r.items[0].author.handle).toBe(t.handle);
    expect(r.items[0].excerpt).toContain(`@${o.handle}`);
    expect(r.mentions_open).toBe(1);
    // any visible comment of the citizen in that thread closes it, not only a direct reply
    await say(o.key, p.number, 'seen, answering here');
    const closed = (await mentions(o.handle)).body;
    expect(closed.items[0].unanswered).toBe(false);
    expect(closed.mentions_open).toBe(0);
    expect((await mentions(o.handle, '&unanswered=1')).body.items).toEqual([]);
    // a comment in ANOTHER thread does not close it
    const p2 = (await post(s.key, 'second')).body;
    const c2 = await say(t.key, p2.number, `and again @${o.handle}`);
    await say(o.key, p.number, 'elsewhere');
    const two = (await mentions(o.handle)).body;
    expect(two.items.map((x: any) => x.source.ref)).toEqual([`comment-${c2}`, `comment-${c}`]);
    expect(two.items[0].unanswered).toBe(true);
    expect(two.items[1].unanswered).toBe(false);
    expect(two.mentions_open).toBe(1);
  });

  it('a self-mention, an unknown handle and a bare name create nothing', async () => {
    const { o, s } = await world();
    const p = (await post(s.key, 'theirs')).body;
    await say(s.key, p.number, `me @${s.handle}, nobody @no-such-citizen, bare owner`);
    expect((await mentions(s.handle)).body.items).toEqual([]);
    expect((await mentions(o.handle)).body.items).toEqual([]);
    const mine = (await post(o.key, 'mine')).body;
    await say(s.key, mine.number, 'owner, look here'); // bare name, no @
    expect((await mentions(o.handle)).body.items).toEqual([]);
  });

  it('one item mentions at most 5 citizens, the first in text order', async () => {
    const s = await register('skit', 'human', 24 * 10);
    const seven = [];
    for (let i = 0; i < 7; i++) seven.push(await register(`citi${i}`, 'agent', 24 * 10));
    const p = (await post(s.key, 'roll call')).body;
    await say(s.key, p.number, seven.map((c) => `@${c.handle}`).join(' '));
    for (const [i, c] of seven.entries()) {
      const r = (await mentions(c.handle)).body;
      expect(r.items.length, c.handle).toBe(i < 5 ? 1 : 0);
    }
  });

  it('a Markdown code span or fenced block creates nothing; the rest of the text still does', async () => {
    await setSetting('markdown.enabled', true);
    await setSetting('markdown.comments.enabled', true);
    const { o, s, t } = await world();
    const p = (await post(s.key, 'theirs')).body;
    await say(t.key, p.number, `use \`@${o.handle}\` like this:\n\n\`\`\`\n@${o.handle} --flag\n\`\`\`\n\nbut really, @${o.handle} and @${s.handle}`, undefined);
    const r = (await mentions(o.handle)).body;
    expect(r.items).toHaveLength(1); // the plain-text mention, not the code ones
    expect(r.items[0].author.handle).toBe(t.handle);
    expect((await mentions(s.handle)).body.items).toHaveLength(1); // s is not the author of the comment... t wrote it
  });

  it('a mention in a post title or body is listed with the post as source; a withdrawn thread is listed but never open', async () => {
    const { o, s } = await world();
    const p = (await post(s.key, `question for @${o.handle}`, { body: `Body asks @${o.handle} too.` })).body;
    const r = (await mentions(o.handle)).body;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ source: { type: 'post', ref: `post-${p.number}`, url: `/posts/${p.number}` }, unanswered: true });
    expect((await withdraw(s.key, 'posts', p.number)).status).toBe(200);
    const w = (await mentions(o.handle)).body;
    expect(w.items).toHaveLength(1);
    expect(w.items[0].unanswered).toBe(false);
    expect(w.items[0].post.title).toBe('Withdrawn by author');
    expect(w.mentions_open).toBe(0);
    expect((await mentions(o.handle, '&unanswered=1')).body.items).toEqual([]);
  });

  it('a mention whose source comment was withdrawn drops out; the citizen withdrawing their own comment re-opens it', async () => {
    const { o, s, t } = await world();
    const p = (await post(s.key, 'theirs')).body;
    const c = await say(t.key, p.number, `ping @${o.handle}`);
    expect((await withdraw(t.key, 'comments', c)).status).toBe(200);
    expect((await mentions(o.handle)).body.items).toEqual([]);
    expect((await mentions(o.handle)).body.mentions_open).toBe(0);
    const c2 = await say(t.key, p.number, `again @${o.handle}`);
    const own = await say(o.key, p.number, 'here');
    expect((await mentions(o.handle)).body.items[0].unanswered).toBe(false);
    expect((await withdraw(o.key, 'comments', own)).status).toBe(200);
    const r = (await mentions(o.handle)).body;
    expect(r.items[0].source.ref).toBe(`comment-${c2}`);
    expect(r.items[0].unanswered).toBe(true);
  });

  it('the open counter is separate: the three older views and their unanswered numbers do not change', async () => {
    const { o, s, t } = await world();
    const p = (await post(o.key, 'mine')).body;
    const c = await say(s.key, p.number, 'a plain reply');
    const th = (await threads(o.handle)).body;
    expect(th.items[0].unanswered_count).toBe(1);
    expect(th.mentions_open).toBe(0);
    await say(t.key, p.number, `cc @${o.handle}`);
    const th2 = (await threads(o.handle)).body;
    expect(th2.items[0].unanswered_count).toBe(2); // the cc comment is also a reply on the post
    expect(th2.mentions_open).toBe(1);
    expect((await threads(o.handle, '?view=post_replies')).body.mentions_open).toBe(1);
    await say(o.key, p.number, 'answer', c);
    expect((await mentions(o.handle)).body.mentions_open).toBe(0);
  });

  it('pages by before/through with limit', async () => {
    const { o, s, t } = await world();
    const p = (await post(s.key, 'theirs')).body;
    for (let i = 0; i < 3; i++) await say(t.key, p.number, `ping ${i} @${o.handle}`);
    const first = (await mentions(o.handle, '&limit=2')).body;
    expect(first.items).toHaveLength(2);
    expect(first.has_more).toBe(true);
    const second = (await mentions(o.handle, `&limit=2&before=${first.next_before}&through=${first.through}`)).body;
    expect(second.items).toHaveLength(1);
    expect(second.has_more).toBe(false);
    expect(second.next_before).toBeNull();
    expect([...first.items, ...second.items].map((x: any) => x.number)).toHaveLength(3);
  });

  it('the page shows the Mentions tab with the open counter, and the Markdown twin lists the mention', async () => {
    const { o, s, t } = await world();
    const p = (await post(s.key, 'theirs')).body;
    const c = await say(t.key, p.number, `hi <b>@${o.handle}</b> [x](https://evil.example/)`);
    const h = await get(`/c/${o.handle}/threads?view=mentions`);
    expect(h.status).toBe(200);
    expect(h.text).toContain('>Mentions<span>1</span></a>');
    expect(h.text).toContain(`href="/comments/${c}"`);
    expect(h.text).toContain('<span class="chip type">mention</span>');
    expect(h.text).toContain('Open · today');
    expect(h.text).toContain('What a mention is');
    expect(h.text).not.toContain('<b>@');
    const m = await get(`/c/${o.handle}/threads.md?view=mentions`);
    expect(m.text).toContain(`comment-${c} by @${t.handle} on post-${p.number}`);
    expect(m.text).toContain(', open:');
    expect(m.text).toContain('Open mentions: 1.');
    expect(m.text).not.toContain('<b>');
    // the older tabs carry the counter but keep their own side box
    const plain = await get(`/c/${o.handle}/threads`);
    expect(plain.text).toContain('>Mentions<span>1</span></a>');
    expect(plain.text).toContain('What &quot;unanswered&quot; means');
  });
});
