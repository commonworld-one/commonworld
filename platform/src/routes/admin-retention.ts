import type { Ctx } from '../context';
import { requireRole } from '../auth';
import { HttpError, json } from '../http';
import { compactUnnamedVisits, pruneVisitLogs } from '../ai-bots';
import { BackupTargetError, pruneBackups } from '../backup';
import { retentionMode } from '../retention-mode';
import { withRetentionLock } from '../retention-lock';

/**
 * POST /v1/admin/retention/run (admin): run the three retention jobs now, in the order the cleanup cron runs them -
 * fold each finished day of the unnamed log, roll each day older than VISIT_RETENTION_DAYS into visit_daily and delete
 * it, then prune old dumps. Same functions and same `RETENTION_MODE` as the cron (src/index.ts), so a manual run cannot
 * delete anything the cron would keep: with the mode off it reports `mode: "off"` and changes nothing.
 */
export async function adminRunRetention(c: Ctx): Promise<Response> {
  const p = requireRole(c.principal, 'admin');
  // A missing bucket or a bucket that does not match the environment is a configuration error, checked before the
  // destructive visit jobs run: 503 with the documented code, not a 500 from deep inside pruneBackups.
  if (!c.env.BACKUPS) throw new HttpError(503, 'backups_not_configured');
  const mode = retentionMode(c.env);
  const now = Date.now();
  // The cron runs the same jobs; the lock makes the two serial, so a manual run cannot race the nightly one.
  return withRetentionLock(c.env, `admin:${p.account.handle}`, async () => {
    console.log(`retention run started by admin @${p.account.handle} (mode ${mode})`);
    // Sequential, never parallel: the roll-up reads a day's raw rows while the fold deletes them.
    const compact = await compactUnnamedVisits(c.env, now, mode);
    const visits = await pruneVisitLogs(c.env, now, mode);
    let backups;
    try {
      backups = await pruneBackups(c.env, now, mode);
    } catch (error) {
      if (error instanceof BackupTargetError) throw new HttpError(503, 'backup_target_mismatch');
      throw error;
    }
    return json(200, { mode, compact, visits, backups });
  }, (held) => {
    console.log(`retention run refused: ${held.holder} holds the lock since ${held.started_at}`);
    // The standard error envelope (src/http.ts): REST and the MCP tool both keep `error.code`, and the holder says
    // which run is in the way.
    throw new HttpError(409, 'retention_running', { holder: held.holder, started_at: held.started_at });
  });
}
