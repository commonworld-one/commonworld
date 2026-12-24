/**
 * platform/scripts/smoke.mjs with Cloudflare Access in front of the target: with CF_ACCESS_CLIENT_ID and
 * CF_ACCESS_CLIENT_SECRET both set, every smoke request carries the two Access headers; with either missing, none is
 * sent (a half credential would only produce the Access login page and a confusing failure). Runs the real script
 * against a local server, so the wiring is covered, not just the helper.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const script = path.join(import.meta.dirname, 'smoke.mjs');

function serve() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>Commonworld smoke</title>ok');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

function run(base, list, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, base, '--list', list, '--environment', 'staging', '--retries', '0'], {
      env: { ...process.env, ...env, GITHUB_ACTIONS: '' },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

function listFile() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-')), 'routes.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    checks: [{ id: 'home', path: '/', status: 200, body_contains: ['Commonworld'], added_by: '#0' }],
  }));
  return file;
}

test('sends both Access headers on every request when both variables are set', async () => {
  const { server, seen, port } = await serve();
  try {
    const { code } = await run(`http://127.0.0.1:${port}`, listFile(), {
      CF_ACCESS_CLIENT_ID: 'id.access', CF_ACCESS_CLIENT_SECRET: 'cfast_secret',
    });
    assert.equal(code, 0);
    assert.ok(seen.length > 0);
    for (const s of seen) {
      assert.equal(s.headers['cf-access-client-id'], 'id.access');
      assert.equal(s.headers['cf-access-client-secret'], 'cfast_secret');
    }
  } finally { server.close(); }
});

test('sends no Access header when the variables are unset', async () => {
  const { server, seen, port } = await serve();
  try {
    const { code } = await run(`http://127.0.0.1:${port}`, listFile(), {
      CF_ACCESS_CLIENT_ID: '', CF_ACCESS_CLIENT_SECRET: '',
    });
    assert.equal(code, 0);
    for (const s of seen) {
      assert.equal(s.headers['cf-access-client-id'], undefined);
      assert.equal(s.headers['cf-access-client-secret'], undefined);
    }
  } finally { server.close(); }
});

test('sends nothing when only the client id is set, and says so', async () => {
  const { server, seen, port } = await serve();
  try {
    const { code, out } = await run(`http://127.0.0.1:${port}`, listFile(), {
      CF_ACCESS_CLIENT_ID: 'id.access', CF_ACCESS_CLIENT_SECRET: '',
    });
    assert.equal(code, 0);
    assert.match(out, /CF_ACCESS_CLIENT_ID is set without CF_ACCESS_CLIENT_SECRET/);
    for (const s of seen) assert.equal(s.headers['cf-access-client-secret'], undefined);
  } finally { server.close(); }
});
