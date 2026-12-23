/**
 * POST /v1/admin/retention/run: the manual trigger for the cleanup cron's three jobs. It must be admin-only and it must
 * obey RETENTION_MODE - the test environment has no RETENTION_MODE, so the run reports `off` and changes nothing, which
 * is exactly what a manual run must do while the switch is off.
 */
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
