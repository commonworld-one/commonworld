import type { Env } from './env';

/**
 * One retention run at a time. The cleanup cron and the manual trigger (POST /v1/admin/retention/run) fold, roll up and
 * delete the same rows: two runs at once can both read a pending day, and the second one's aggregate - computed from
 * rows the first already folded - would replace the correct visit_daily row. The lock is a single row in
 * `retention_lock` (migration 0031). A row older than STALE_MS may be taken over, so an invocation killed mid-run
 * cannot stop retention forever.
 */
const STALE_MS = 2 * 60 * 60 * 1000;

export interface RetentionLock {
  holder: string;
  started_at: string;
}

export interface LockResult {
  acquired: boolean;
  held_by?: RetentionLock;
}

/** Takes the lock, or reports who holds it. `holder` names the run: 'cron' or 'admin:<handle>'. */
export async function acquireRetentionLock(env: Env, holder: string, now: number = Date.now()): Promise<LockResult> {
  const at = new Date(now).toISOString();
  const ins = await env.DB.prepare(
    'INSERT INTO retention_lock (id, holder, started_at) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING',
  ).bind(holder, at).run();
  if ((ins.meta.changes ?? 0) > 0) return { acquired: true };
  const row = await env.DB.prepare('SELECT holder, started_at FROM retention_lock WHERE id = 1').first<RetentionLock>();
  if (!row) return { acquired: false };
  if (now - Date.parse(row.started_at) < STALE_MS) return { acquired: false, held_by: row };
  // Stale: take it over, but only if nobody replaced the row between the read and the write.
  const take = await env.DB.prepare(
    'UPDATE retention_lock SET holder = ?, started_at = ? WHERE id = 1 AND started_at = ?',
  ).bind(holder, at, row.started_at).run();
  if ((take.meta.changes ?? 0) > 0) return { acquired: true };
  return { acquired: false, held_by: row };
}

/** Removes the lock if this run still holds it (a taken-over row belongs to the run that took it). */
export async function releaseRetentionLock(env: Env, holder: string): Promise<void> {
  await env.DB.prepare('DELETE FROM retention_lock WHERE id = 1 AND holder = ?').bind(holder).run();
}

/**
 * Runs `fn` under the lock. `onBusy` says what to do when another run holds it: the cron logs and skips, the manual
 * trigger answers 409.
 */
export async function withRetentionLock<T>(
  env: Env,
  holder: string,
  fn: () => Promise<T>,
  onBusy: (held: RetentionLock) => T | Promise<T>,
): Promise<T> {
  const lock = await acquireRetentionLock(env, holder);
  if (!lock.acquired) return onBusy(lock.held_by ?? { holder: 'unknown', started_at: new Date(0).toISOString() });
  try {
    return await fn();
  } finally {
    await releaseRetentionLock(env, holder);
  }
}
