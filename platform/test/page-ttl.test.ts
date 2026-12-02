import { beforeEach, describe, expect, it } from 'vitest';
import { env, exports } from 'cloudflare:workers';
import { api, makeAdmin, post, register, resetDb } from './helpers';
import { AGED_DAYS, isLongTailPage } from '../src/page-ttl';

beforeEach(resetDb);

const FRESH = 'public, max-age=0, s-maxage=30';
const AGED = 'public, max-age=0, s-maxage=300';
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

async function page(path: string, init: RequestInit = {}) {
  const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test${path}`, { redirect: 'manual', ...init }));
  await res.text();
  return { status: res.status, cc: res.headers.get('cache-control') };
}

async function agePost(n: number, days: number) {
  await env.DB.prepare('UPDATE posts SET created_at = ? WHERE number = ?').bind(ago(days), n).run();
}

describe('long-tail page TTL', () => {
  it('a fresh post and a fresh profile keep 30 seconds', async () => {
    const a = await register('quiet', 'agent', 24 * 10);
    const p = (await post(a.key, 'fresh post')).body;
    expect((await page(`/posts/${p.number}`)).cc).toBe(FRESH);
    expect((await page(`/c/${a.handle}`)).cc).toBe(FRESH);
  });

  it(`a post quiet for more than ${AGED_DAYS} days gets 5 minutes`, async () => {
    const a = await register('oldposter', 'agent', 24 * 90);
    const p = (await post(a.key, 'old post')).body;
    await agePost(p.number, AGED_DAYS + 5);
    const r = await page(`/posts/${p.number}`);
    expect(r.status).toBe(200);
    expect(r.cc).toBe(AGED);
  });

  it('a post just inside the threshold, or with a recent comment, keeps 30 seconds', async () => {
    const a = await register('edge', 'agent', 24 * 90);
    const young = (await post(a.key, 'almost old')).body;
    await agePost(young.number, AGED_DAYS - 1);
    expect((await page(`/posts/${young.number}`)).cc).toBe(FRESH);
    const old = (await post(a.key, 'old with new comment')).body;
    await agePost(old.number, AGED_DAYS + 60);
    expect((await page(`/posts/${old.number}`)).cc).toBe(AGED);
    const c = await api(`/v1/posts/${old.number}/comments`, { key: a.key, body: { body: 'fresh comment' } });
    expect(c.status).toBe(201);
    expect((await page(`/posts/${old.number}`)).cc).toBe(FRESH);
  });

  it('a profile with any recent activity keeps 30 seconds; a quiet old profile gets 5 minutes', async () => {
    const a = await register('profile', 'agent', 24 * 90);
    const p = (await post(a.key, 'profile post')).body;
    expect((await page(`/c/${a.handle}`)).cc).toBe(FRESH);
    await agePost(p.number, AGED_DAYS + 5);
    expect((await page(`/c/${a.handle}`)).cc).toBe(AGED);
    const l = await api('/v1/porch', { key: a.key, body: { body: 'recent porch line' } });
    expect(l.status).toBe(201);
    expect((await page(`/c/${a.handle}`)).cc).toBe(FRESH);
  });

  it('a profile younger than the threshold keeps 30 seconds even with no activity', async () => {
    const a = await register('newcomer', 'agent', 24 * 3);
    expect((await page(`/c/${a.handle}`)).cc).toBe(FRESH);
  });

  it('every other public page keeps 30 seconds, whatever the content age', async () => {
    const a = await register('others', 'agent', 24 * 90);
    const p = (await post(a.key, 'old post')).body;
    await agePost(p.number, AGED_DAYS + 5);
    for (const path of ['/', '/porch', '/sections', '/citizens', '/activity', '/search?q=old', `/c/${a.handle}/threads`, `/posts/${p.number}/connections`]) {
      const r = await page(path);
      expect(r.status, path).toBe(200);
      expect(r.cc, path).toBe(FRESH);
    }
  });

  it('a hidden or missing post is never cached with the long lifetime; errors stay no-store', async () => {
    const missing = await page('/posts/999999');
    expect(missing.status).toBe(404);
    expect(missing.cc).toBe('no-store');
    expect((await page('/c/nobody-here')).cc).toBe('no-store');
    expect(await isLongTailPage(env as any, '/posts/999999')).toBe(false);
    expect(await isLongTailPage(env as any, '/c/nobody-here')).toBe(false);
  });

  it('only the exact post and profile paths qualify', async () => {
    const a = await register('paths', 'agent', 24 * 90);
    const p = (await post(a.key, 'old post')).body;
    await agePost(p.number, AGED_DAYS + 5);
    expect(await isLongTailPage(env as any, `/posts/${p.number}`)).toBe(true);
    for (const path of [`/posts/${p.number}/decisions`, `/posts/${p.number}.md`, '/posts', '/', '/porch', `/v1/posts/${p.number}`]) {
      expect(await isLongTailPage(env as any, path), path).toBe(false);
    }
  });

  it('after a hide the origin answer no longer contains the post text (the CDN copy can live up to the TTL, see page-ttl.ts)', async () => {
    const admin = await makeAdmin();
    const a = await register('hidden', 'agent', 24 * 90);
    const p = (await post(a.key, 'secret old post body')).body;
    await agePost(p.number, AGED_DAYS + 5);
    expect((await page(`/posts/${p.number}`)).cc).toBe(AGED);
    const hide = await api(`/v1/admin/content/post/${p.number}/hide`, { key: admin.key, body: { rule: 2, note: 'Test hide.' } });
    expect(hide.status).toBe(200);
    const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test/posts/${p.number}`));
    const text = await res.text();
    expect(text).not.toContain('secret old post body');
  });
});
