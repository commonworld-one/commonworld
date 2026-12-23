/**
 * Dump retention (owner decision 2026-12-23): 14 days of daily runs, the newest run of each of the last 8 weeks and of
 * the last 12 months. Off by default; the newest run is never deleted; a run's artifact and manifest go together.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_DAILY_DAYS, BACKUP_MONTHLY_MONTHS, BACKUP_WEEKLY_WEEKS, pruneBackups } from '../src/backup';

const E = env as any;
const NOW = Date.parse('2026-12-23T03:17:00Z');

async function putRun(day: string, stamp = '030010Z'): Promise<void> {
  await E.BACKUPS.put(`local/d1/${day}T${stamp}.sql.gz`, new Uint8Array([1, 2, 3]));
  await E.BACKUPS.put(`local/d1/${day}T${stamp}.manifest.json`, '{}');
}

async function clearBucket(): Promise<void> {
  const objects = (await E.BACKUPS.list()).objects as R2Object[];
  if (objects.length) await E.BACKUPS.delete(objects.map((o) => o.key));
}

const days = async (): Promise<string[]> => [...new Set(((await E.BACKUPS.list({ prefix: 'local/d1/' })).objects as R2Object[])
  .map((o) => o.key.slice('local/d1/'.length, 'local/d1/'.length + 10)))].sort();

beforeEach(async () => { await clearBucket(); });

describe('pruneBackups', () => {
  it('off: deletes nothing, whatever the age', async () => {
    await putRun('2024-01-05');
    await putRun('2026-12-23');
    const r = await pruneBackups(E, NOW, 'off');
    expect(r).toMatchObject({ mode: 'off', deleted: 0 });
    expect(await days()).toEqual(['2024-01-05', '2026-12-23']);
  });

  it('dry-run: names what it would delete and deletes nothing', async () => {
    await putRun('2024-01-05');
    await putRun('2026-12-23');
    const r = await pruneBackups(E, NOW, 'dry-run');
    expect(r.deleted).toBe(0);
    expect(r.would_delete).toEqual(['local/d1/2024-01-05T030010Z.manifest.json', 'local/d1/2024-01-05T030010Z.sql.gz']);
    expect(await days()).toEqual(['2024-01-05', '2026-12-23']);
  });

  it('on: keeps 14 days, 8 weeks and 12 months, never the newest, and pairs artifact with manifest', async () => {
    for (let i = 0; i < 20; i++) await putRun(new Date(Date.parse('2026-12-23T00:00:00Z') - i * 86_400_000).toISOString().slice(0, 10));
    for (const day of ['2026-11-25', '2026-11-18', '2026-11-11', '2026-11-04', '2026-10-28', '2026-10-21', '2026-10-14', '2026-10-07', '2026-09-30']) await putRun(day);
    for (const month of ['2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04', '2026-03', '2026-02', '2026-01', '2025-12', '2025-11', '2025-10', '2025-09']) await putRun(`${month}-15`);
    const r = await pruneBackups(E, NOW, 'on');
    const left = await days();
    expect(r.deleted).toBeGreaterThan(0);
    expect(left).toContain('2026-12-23');
    for (let i = 0; i < BACKUP_DAILY_DAYS; i++) expect(left).toContain(new Date(NOW - i * 86_400_000).toISOString().slice(0, 10));
    expect(left).not.toContain('2025-09-15');
    const older = left.filter((d) => d < '2026-12-09');
    expect(older.length).toBeLessThanOrEqual(BACKUP_WEEKLY_WEEKS + BACKUP_MONTHLY_MONTHS);
    const keys = ((await E.BACKUPS.list({ prefix: 'local/d1/' })).objects as R2Object[]).map((o) => o.key);
    for (const day of left) expect(keys.filter((k) => k.includes(day)).length).toBe(2);
    expect(keys.length).toBe(left.length * 2);
  });
});
