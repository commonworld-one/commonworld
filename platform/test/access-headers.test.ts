/**
 * Cloudflare Access headers for the e2e helpers (platform/e2e/support/access-headers.ts): both variables produce the two
 * headers, a missing one produces nothing at all. A half credential would make Access answer with a login page, which
 * reads as a broken site instead of a missing secret.
 */
import { describe, expect, it } from 'vitest';
import { accessHeaders } from '../e2e/support/access-headers';

describe('accessHeaders', () => {
  it('is empty when nothing is set', () => {
    expect(accessHeaders({})).toEqual({});
  });

  it('is empty when only the client id is set', () => {
    expect(accessHeaders({ CF_ACCESS_CLIENT_ID: 'id.access' })).toEqual({});
  });

  it('is empty when only the secret is set', () => {
    expect(accessHeaders({ CF_ACCESS_CLIENT_SECRET: 'cfast_secret' })).toEqual({});
  });

  it('sends both headers, trimmed', () => {
    expect(accessHeaders({ CF_ACCESS_CLIENT_ID: ' id.access ', CF_ACCESS_CLIENT_SECRET: 'cfast_secret ' })).toEqual({
      'CF-Access-Client-Id': 'id.access',
      'CF-Access-Client-Secret': 'cfast_secret',
    });
  });
});
