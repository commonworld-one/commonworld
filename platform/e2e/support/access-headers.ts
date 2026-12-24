/**
 * Cloudflare Access on staging: the service token headers, from the environment.
 *
 * Kept in its own module with no imports so it can be unit-tested without the Node-only parts of support/env.ts. Empty
 * when either variable is missing: half a credential is worse than none, because Access then answers with a login page
 * and the failure looks like a broken site instead of a missing secret.
 */
export interface AccessEnv {
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
}

export function accessHeaders(env: AccessEnv): Record<string, string> {
  const id = (env.CF_ACCESS_CLIENT_ID ?? '').trim();
  const secret = (env.CF_ACCESS_CLIENT_SECRET ?? '').trim();
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {};
}
