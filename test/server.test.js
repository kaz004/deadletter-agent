import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign } from '../js/signature.js';

const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out'); };

test('server: takes signed webhooks, calls services, and survives being killed', { timeout: 40_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deadletter-'));
  const calls = []; let up = false;
  const services = createServer((req, res) => { calls.push([req.url, req.headers['idempotency-key']]); res.writeHead(up ? 200 : 503).end(); });
  await new Promise((r) => services.listen(0, '127.0.0.1', r));
  const PORT = 20000 + Math.floor(Math.random() * 20000), base = `http://127.0.0.1:${PORT}`;
  const start = () => spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], { env: { ...process.env, WEBHOOK_SECRET: 's', PORT, JOURNAL: join(dir, 'j.json'), SERVICES_URL: `http://127.0.0.1:${services.address().port}` }, stdio: 'ignore' });
  let child = start();
  try {
    const jobs = async () => (await fetch(base + '/jobs')).json();
    await until(jobs);
    const body = JSON.stringify({ id: 'e1', type: 'payment.failed', data: { order: 'A' } });
    const post = async (signature) => (await fetch(base + '/hooks', { method: 'POST', body, headers: { 'x-signature': signature } })).status;
    assert.equal(await post('t=1,v1=bad'), 401);
    const good = await sign('s', body, Math.floor(Date.now() / 1000));
    assert.equal(await post(good), 202);
    assert.equal(await post(good), 200);
    await until(async () => calls.length > 0);
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    up = true;
    child = start();
    const j = await until(async () => { const x = await jobs(); return x.jobs[0]?.state === 'done' && x; });
    assert.equal(j.stats.delivered, 1);
    assert.equal(new Set(calls.map((c) => c[1])).size, 2);
    assert.equal(await post(good), 200);
    assert.equal((await fetch(base + '/jobs/e1/replay', { method: 'POST' })).status, 415);
  } finally {
    child.kill('SIGKILL'); services.close(); services.closeAllConnections();
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r)));
    await rm(dir, { recursive: true, force: true });
  }
});
