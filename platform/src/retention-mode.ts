import type { Env } from './env';

/**
 * How the destructive retention jobs run (owner decision 2026-12-23): deleting old visit logs and old dumps cannot be
 * undone, so the code ships with them off. `off` = the jobs do nothing; `dry-run` = they compute what they would
 * delete and log it, and delete nothing; `on` = they delete. Set with the `RETENTION_MODE` var in wrangler.toml.
 */
export type RetentionMode = 'off' | 'dry-run' | 'on';

export function retentionMode(env: Pick<Env, 'RETENTION_MODE'>): RetentionMode {
  const value = (env.RETENTION_MODE ?? '').trim().toLowerCase();
  return value === 'on' ? 'on' : value === 'dry-run' ? 'dry-run' : 'off';
}
