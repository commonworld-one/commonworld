/**
 * Visit log retention (owner decision 2026-12-23): raw logs are rolled up into visit_daily and then deleted, and the
 * switch decides whether any of it happens. Deletion is irreversible, so `off` and `dry-run` must touch nothing.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { compactUnnamedVisits, NON_200_PATH, pruneVisitLogs, recordAiBotVisit, recordUnnamedAgentVisit, visitRetentionDays } from '../src/ai-bots';
import { retentionMode } from '../src/retention-mode';
import { resetDb } from './helpers';

const E = env as any;
/** The same env with the 90-day window the owner chose, so the tests do not depend on the 400-day default. */
const E90 = () => ({ DB: E.DB, BACKUPS: E.BACKUPS, ENVIRONMENT: E.ENVIRONMENT, VISIT_RETENTION_DAYS: '90' }) as any;
const NOW = Date.parse('2026-12-23T03:17:00Z');

async function seedDay(day: string, rows = 3): Promise<void> {
  for (let i = 0; i < rows; i++) {
    await E.DB.prepare('INSERT INTO ai_bot_visits (day, bot, verified, category, path, status, count) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(day, i % 2 ? 'GPTBot' : 'ClaudeBot', 'unknown', '', i === 0 ? '/atlas' : '/', i === 0 ? 200 : 404, 2 + i).run();
    await E.DB.prepare('INSERT INTO unnamed_agent_visits (day, class, family, path, status, count) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(day, 'unnamed-agent', i === 0 ? 'curl' : `python-requests-${i}`, '/atlas', 200, 1 + i).run();
  }
}

const counts = async () => ({
  named: (await E.DB.prepare('SELECT count(*) AS n FROM ai_bot_visits').first()).n as number,
  unnamed: (await E.DB.prepare('SELECT count(*) AS n FROM unnamed_agent_visits').first()).n as number,
  daily: (await E.DB.prepare('SELECT count(*) AS n FROM visit_daily').first()).n as number,
});

beforeEach(async () => { await resetDb(); });

describe('retention switch', () => {
  it('is off unless RETENTION_MODE says otherwise', () => {
    expect(retentionMode({})).toBe('off');
    expect(retentionMode({ RETENTION_MODE: 'nonsense' })).toBe('off');
    expect(retentionMode({ RETENTION_MODE: 'dry-run' })).toBe('dry-run');
    expect(retentionMode({ RETENTION_MODE: ' ON ' })).toBe('on');
  });

  it('keeps the 400-day default when VISIT_RETENTION_DAYS is unset', () => {
    expect(visitRetentionDays({})).toBe(400);
    expect(visitRetentionDays({ VISIT_RETENTION_DAYS: '90' })).toBe(90);
    expect(visitRetentionDays({ VISIT_RETENTION_DAYS: '0' })).toBe(400);
  });
});

describe('pruneVisitLogs', () => {
  it('off: reports nothing and deletes nothing', async () => {
    await seedDay('2026-01-02');
    const r = await pruneVisitLogs(E90(), NOW, 'off');
    expect(r).toMatchObject({ mode: 'off', days: 0, deleted: 0 });
    expect(await counts()).toEqual({ named: 3, unnamed: 3, daily: 0 });
  });

  it('dry-run: counts the rows it would delete and writes nothing', async () => {
    await seedDay('2026-01-02', 2);
    await seedDay('2026-12-22', 1);
    const r = await pruneVisitLogs(E90(), NOW, 'dry-run');
    expect(r.mode).toBe('dry-run');
    expect(r.cutoff_day).toBe('2026-09-24');
    expect(r.days).toBe(1);
    expect(r.rows).toBe(4);
    expect(r.deleted).toBe(0);
    expect(await counts()).toEqual({ named: 3, unnamed: 3, daily: 0 });
  });

  it('on: rolls the old day up first, then deletes only that day', async () => {
    await seedDay('2026-01-02', 2);
    await seedDay('2026-12-22', 1);
    const r = await pruneVisitLogs(E90(), NOW, 'on');
    expect(r).toMatchObject({ days: 1, rolled: 1, deleted: 4 });
    const daily = await E.DB.prepare('SELECT * FROM visit_daily').all();
    expect(daily.results).toHaveLength(1);
    const row: any = daily.results[0];
    expect(row.day).toBe('2026-01-02');
    expect(row.named_hits).toBe(5);
    expect(row.unnamed_hits).toBe(3);
    expect(row.bots).toBe(2);
    expect(row.families).toBe(2);
    expect(row.paths).toBe(2);
    expect(JSON.parse(row.top_paths)[0]).toMatchObject({ path: '/atlas' });
    expect(await counts()).toEqual({ named: 1, unnamed: 1, daily: 1 });
  });

  it('a second run does not roll the same day up twice', async () => {
    await seedDay('2026-01-02', 1);
    await pruneVisitLogs(E90(), NOW, 'on');
    const again = await pruneVisitLogs(E90(), NOW, 'on');
    expect(again.days).toBe(0);
    expect(await counts()).toEqual({ named: 0, unnamed: 0, daily: 1 });
  });
});

describe('path cardinality', () => {
  it('keeps the path for a named bot, buckets it for an unnamed client', async () => {
    await recordAiBotVisit(E, 'GPTBot', '/some/page/1234', 404, NOW);
    await recordAiBotVisit(E, 'GPTBot', '/atlas', 200, NOW);
    await recordUnnamedAgentVisit(E, 'unnamed-agent', '', '/another/random/1', 404, NOW);
    await recordUnnamedAgentVisit(E, 'unnamed-agent', '', '/llms.txt', 200, NOW);
    const named = (await E.DB.prepare('SELECT path FROM ai_bot_visits ORDER BY path').all()).results.map((r: any) => r.path);
    expect(named).toEqual(['/atlas', '/some/page/1234']); // a named bot keeps its real path, even on a 404
    const unnamed = (await E.DB.prepare('SELECT path FROM unnamed_agent_visits ORDER BY path').all()).results.map((r: any) => r.path);
    expect(unnamed).toEqual([NON_200_PATH, '/llms.txt']); // an unnamed client never carries a non-200 path
  });
});

describe('compactUnnamedVisits', () => {
  async function seedPaths(day: string): Promise<void> {
    // 30 distinct paths, each hit a different number of times; the 20 busiest must survive
    for (let i = 0; i < 30; i++) {
      await E.DB.prepare('INSERT INTO unnamed_agent_visits (day, class, family, path, status, count) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(day, 'unnamed-agent', 'curl', `/p/${i}`, 200, 100 - i).run();
    }
    await E.DB.prepare('INSERT INTO unnamed_agent_visits (day, class, family, path, status, count) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(day, 'generic-http-client', 'python-requests', NON_200_PATH, 404, 15).run();
  }

  it('off and dry-run change nothing', async () => {
    await seedPaths('2026-12-22');
    expect(await compactUnnamedVisits(E, NOW, 'off')).toMatchObject({ days: 0, collapsed: 0 });
    const dry = await compactUnnamedVisits(E, NOW, 'dry-run');
    expect(dry.mode).toBe('dry-run');
    expect(dry.days).toBe(1);
    expect(dry.collapsed).toBe(0);
    expect((await E.DB.prepare('SELECT count(*) AS n FROM unnamed_agent_visits').first() as any).n).toBe(31);
  });

  it('on: keeps the top 20 paths and folds the tail into one (other) row', async () => {
    await seedPaths('2026-12-22');
    await E.DB.prepare('INSERT INTO unnamed_agent_visits (day, class, family, path, status, count) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('2026-12-23', 'unnamed-agent', 'curl', '/today', 200, 1).run(); // today is never compacted
    const r = await compactUnnamedVisits(E, NOW, 'on');
    expect(r).toMatchObject({ days: 1, rows_before: 31, rows_after: 22, collapsed: 9 }); // 10 tail rows became 1
    const paths = (await E.DB.prepare("SELECT path, count FROM unnamed_agent_visits WHERE day = '2026-12-22' ORDER BY path").all()).results as any[];
    const kept = paths.filter((p) => p.path.startsWith('/p/'));
    expect(kept).toHaveLength(20);
    expect(kept.map((p) => p.path)).toContain('/p/0');
    expect(kept.map((p) => p.path)).not.toContain('/p/29');
    const other = paths.find((p) => p.path === '(other)');
    expect(other.count).toBe([80, 79, 78, 77, 76, 75, 74, 73, 72, 71].reduce((a, b) => a + b, 0));
    expect(paths.filter((p) => p.path === NON_200_PATH)).toHaveLength(1);
    const compacted = (await E.DB.prepare("SELECT * FROM visit_compacted WHERE day = '2026-12-22'").first()) as any;
    expect(compacted.rows_before).toBe(31);
    expect(compacted.rows_after).toBe(paths.length);
    expect((await E.DB.prepare("SELECT count(*) AS n FROM unnamed_agent_visits WHERE day = '2026-12-23'").first() as any).n).toBe(1);
    const again = await compactUnnamedVisits(E, NOW, 'on');
    expect(again.days).toBe(0);
  });
});
