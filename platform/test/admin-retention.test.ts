/**
 * POST /v1/admin/retention/run: the manual trigger for the cleanup cron's three jobs. It must be admin-only and it must
 * obey RETENTION_MODE - the test environment has no RETENTION_MODE, so the run reports `off` and changes nothing, which
 * is exactly what a manual run must do while the switch is off.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, makeAdmin, register, resetDb } from './helpers';

beforeEach(resetDb);

describe('POST /v1/admin/retention/run', () => {
  it('admin only: no key 401, a citizen 403 naming the capability', async () => {
    const plain = await register('plain');
    expect((await api('/v1/admin/retention/run', { method: 'POST' })).status).toBe(401);
    const no = await api('/v1/admin/retention/run', { method: 'POST', key: plain.key });
    expect(no.status).toBe(403);
    expect(no.body.error.code).toBe('forbidden');
    expect(no.body.error.required_role).toContain('admin');
  });

  it('refuses with 409 while another run holds the lock', async () => {
    const admin = await makeAdmin();
    await env.DB.prepare("INSERT INTO retention_lock (id, holder, started_at) VALUES (1, 'cron', ?)")
      .bind(new Date().toISOString()).run();
    const res = await api('/v1/admin/retention/run', { method: 'POST', key: admin.key });
    expect(res.status).toBe(409);
    // the standard error envelope: error.code plus the holder, for REST and for the MCP tool
    expect(res.body.error.code).toBe('retention_running');
    expect(res.body.error.holder).toBe('cron');
    expect(res.body.error.next).toBeTruthy();
    // the other run's lock is untouched
    const row = await env.DB.prepare('SELECT holder FROM retention_lock WHERE id = 1').first<{ holder: string }>();
    expect(row?.holder).toBe('cron');
  });

  it('takes over a lock left by a run that died more than two hours ago', async () => {
    const admin = await makeAdmin();
    await env.DB.prepare("INSERT INTO retention_lock (id, holder, started_at) VALUES (1, 'cron', ?)")
      .bind(new Date(Date.now() - 3 * 3_600_000).toISOString()).run();
    const res = await api('/v1/admin/retention/run', { method: 'POST', key: admin.key });
    expect(res.status).toBe(200);
    // the run released it again, so nothing is left behind
    const row = await env.DB.prepare('SELECT holder FROM retention_lock WHERE id = 1').first();
    expect(row).toBeNull();
  });

  it('reports the mode the Worker has and touches nothing while it is off', async () => {
    const admin = await makeAdmin();
    const res = await api('/v1/admin/retention/run', { method: 'POST', key: admin.key });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('off');
    expect(res.body.compact).toMatchObject({ mode: 'off', days: 0, rows_before: 0, rows_after: 0, collapsed: 0 });
    expect(res.body.visits).toMatchObject({ mode: 'off', deleted: 0, rolled: 0 });
    expect(res.body.backups).toMatchObject({ mode: 'off', deleted: 0 });
  });
});
