/**
 * HEAD must answer like GET without a body, including when the request carries a body.
 *
 * The HEAD -> GET rewrite in `route()` used to clone the request (`new Request(request, { method: 'GET' })`), which
 * throws for a request with a body; a Content-Length header alone is enough, even `0`. The throw landed in the outer
 * catch and answered `500 internal_error` on every path: on 2026-12-10 that was 75 responses from one scanner, 67 to
 * backup-file probes and 8 to the home page. A page route, an unknown path and a `/v1` route must all answer like GET.
 */
import { exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from './helpers';

beforeEach(resetDb);

async function head(path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test${path}`, { method: 'HEAD', redirect: 'manual', headers }));
  return { status: res.status, text: await res.text() };
}

async function get(path: string): Promise<{ status: number; text: string }> {
  const res: Response = await (exports as any).default.fetch(new Request(`https://cw.test${path}`, { redirect: 'manual' }));
  return { status: res.status, text: await res.text() };
}

describe('HEAD with Content-Length (a request that carries a body)', () => {
  it('answers a page route like GET, never 500', async () => {
    expect((await get('/')).status).toBe(200);
    const res = await head('/', { 'content-length': '0' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('');
  });

  it('answers an unknown path with 404, never 500', async () => {
    expect((await get('/old.zip')).status).toBe(404);
    expect((await head('/old.zip', { 'content-length': '0' })).status).toBe(404);
  });

  it('answers a /v1 route like GET, never 500', async () => {
    expect((await get('/v1/posts')).status).toBe(200);
    const res = await head('/v1/posts', { 'content-length': '0' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('');
  });
});

describe('HEAD without a body keeps working (the rewrite stays)', () => {
  it('a page route answers 200 and an unknown path 404', async () => {
    expect((await head('/')).status).toBe(200);
    expect((await head('/nope-not-here')).status).toBe(404);
  });
});
