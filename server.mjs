// The same engine as a real webhook receiver. No dependencies.
//   WEBHOOK_SECRET=... node server.mjs
// Steps are sent to SERVICES_URL/<service>/<action> with an Idempotency-Key header.
// Without SERVICES_URL they are only logged.
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Engine, ServiceError } from './js/engine.js';
import { realClock } from './js/clock.js';

const { WEBHOOK_SECRET, SERVICES_URL, PORT = 8787, JOURNAL = 'data/journal.json' } = process.env;
if (!WEBHOOK_SECRET) { console.error('Set WEBHOOK_SECRET first. It must match the secret that signs your webhooks.'); process.exit(1); }

async function call({ service, action, data, key }) {
  if (!SERVICES_URL) { console.log(`${service}.${action}`, key); return {}; }
  let res;
  try { res = await fetch(`${SERVICES_URL.replace(/\/$/, '')}/${service}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(data) }); }
  catch { throw new ServiceError('could not connect'); }
  if (res.ok) return {};
  const wait = Number(res.headers.get('retry-after')) * 1000 || 0;
  throw new ServiceError(`answered ${res.status}`, { retry: res.status === 408 || res.status === 429 || res.status >= 500, wait });
}

// Write the journal to a new file, then swap it in, so a crash never leaves half a file.
// Calls made while a write is under way share the next one.
let last = Promise.resolve(), next = null;
function save() {
  if (next) return next;
  const mine = next = last.then(async () => {
    next = null;
    await mkdir(dirname(JOURNAL), { recursive: true });
    await writeFile(JOURNAL + '.tmp', engine.journal());
    await rename(JOURNAL + '.tmp', JOURNAL);
  });
  last = mine.catch((e) => console.error('The journal could not be saved:', e.message));
  return mine;
}

const journal = await readFile(JOURNAL, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
let engine;
engine = new Engine({ clock: realClock, secret: WEBHOOK_SECRET, call, journal, onChange: () => { if (engine) save().catch(() => {}); } });

async function body(req, max = 256 * 1024) {
  const parts = []; let size = 0;
  for await (const p of req) { size += p.length; if (size > max) throw Object.assign(new Error('Too large'), { status: 413 }); parts.push(p); }
  return Buffer.concat(parts).toString('utf8');
}

// Listens on this computer only. Put a proxy in front of /hooks and nothing else:
// the /jobs routes have no login.
createServer(async (req, res) => {
  const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  try {
    const path = new URL(req.url, 'http://x').pathname;
    if (req.method === 'POST' && path === '/hooks') {
      const r = await engine.receive({ body: await body(req), signature: req.headers['x-signature'] });
      if (r.status < 300) await save(); // say yes only once it is on disk
      return reply(r.status, { message: r.message });
    }
    if (req.method === 'GET' && path === '/jobs') return reply(200, { stats: engine.stats, jobs: [...engine.jobs.values()] });
    const m = path.match(/^\/jobs\/([^/]+)\/(replay|discard|decide)$/);
    if (req.method === 'POST' && m) {
      // A browser page on another site must not be able to press these buttons.
      if (!/^application\/json/.test(req.headers['content-type'] || '')) return reply(415, { message: 'Send application/json' });
      const id = decodeURIComponent(m[1]), input = JSON.parse((await body(req)) || '{}');
      const ok = m[2] === 'decide' ? engine.decide(id, input.answer) : m[2] === 'replay' ? engine.replay(id, input.data) : engine.discard(id);
      return reply(ok ? 200 : 409, { message: ok ? 'Done' : 'That event is not waiting for this' });
    }
    reply(404, { message: 'Not found' });
  } catch (e) { reply(e.status || (e instanceof SyntaxError ? 400 : 500), { message: e.status ? e.message : e instanceof SyntaxError ? 'The body is not JSON' : 'Something went wrong' }); }
}).listen(PORT, '127.0.0.1', () => console.log(`Listening on http://localhost:${PORT}/hooks`));
