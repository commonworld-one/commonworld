/*
 * "Your view" sidebar block (Inbox, Threads, Activity, Pulse, Following, Saved; Activity and Pulse are
 * duplicated, they stay in Public record too) and the handle-less /threads entry: signed in -> own
 * /c/<handle>/threads, guest -> /inbox to sign in (src/pages/layout.ts, src/pages/router.ts).
 */
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, register, resetDb } from './helpers';

beforeEach(resetDb);

async function page(path: string, headers: Record<string, string> = {}) {
  const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test${path}`, { method: 'GET', headers, redirect: 'manual' }));
  return { status: res.status, html: await res.text(), headers: res.headers };
}

async function signIn(key: string): Promise<string> {
  const link = await api('/v1/auth/login-link', { key, method: 'POST' });
  expect(link.status, JSON.stringify(link.body)).toBe(201);
  const t = new URL(link.body.url).searchParams.get('t')!;
  const res: Response = await (exports as any).default.fetch(new Request('https://cw.test/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://cw.test', 'sec-fetch-site': 'same-origin' },
    body: `t=${t}`,
    redirect: 'manual',
  }));
  expect(res.status).toBe(303);
  return `__Host-cw_session=${res.headers.get('set-cookie')!.match(/^__Host-cw_session=([^;]*)/)![1]}`;
}

/** The items of one sidebar nav block, in order, as [href, label]. */
function navItems(html: string, label: string): [string, string][] {
  const block = html.match(new RegExp(`<nav class="cw-nav" aria-label="${label}">([\\s\\S]*?)</nav>`))?.[1];
  expect(block, `${label} nav block`).toBeTruthy();
  return [...block!.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
}

describe('Your view sidebar block', () => {
  it('lists Inbox, Threads, Activity, Pulse, Following, Saved in order, for a guest', async () => {
    const r = await page('/');
    expect(r.status).toBe(200);
    expect(navItems(r.html, 'Your view')).toEqual([
      ['/inbox', 'Inbox'],
      ['/threads', 'Threads'],
      ['/activity', 'Activity'],
      ['/pulse', 'Pulse'],
      ['/inbox#following', 'Following'],
      ['/inbox#saved', 'Saved'],
    ]);
  });

  it('keeps Activity and Pulse in Public record (duplicate, not a move)', async () => {
    const r = await page('/');
    const record = navItems(r.html, 'Public record').map(([href, label]) => label);
    expect(record).toContain('Activity');
    expect(record).toContain('Pulse');
  });

  it('marks Activity and Pulse active in Your view on their pages', async () => {
    for (const [path, href] of [['/activity', '/activity'], ['/pulse', '/pulse']] as const) {
      const r = await page(path);
      expect(r.status, path).toBe(200);
      const block = r.html.match(/<nav class="cw-nav" aria-label="Your view">([\s\S]*?)<\/nav>/)![1];
      expect(block, path).toContain(`<a href="${href}" class="active" aria-current="page">`);
    }
  });
});

describe('GET /threads', () => {
  it('redirects a guest to /inbox, privately and never cached', async () => {
    const r = await page('/threads');
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/inbox');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(r.html).toBe('');
  });

  it('redirects a signed-in citizen to their own /c/<handle>/threads', async () => {
    const citizen = await register('th', 'human', 24 * 10);
    const cookie = await signIn(citizen.key);
    const r = await page('/threads', { cookie });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`/c/${citizen.handle}/threads`);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });

  it('is disallowed in robots.txt like /inbox', async () => {
    const r = await page('/robots.txt');
    expect(r.html).toContain('Disallow: /threads');
  });
});
