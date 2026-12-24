import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, ServiceError } from '../js/engine.js';
import { SteppedClock, seeded } from '../js/clock.js';
import { sign, verify } from '../js/signature.js';
import { Triage } from '../js/triage.js';
import { Practice } from '../js/services.js';

const SECRET = 'test-secret';
function rig({ modes, call, seed = 1, limits } = {}) {
  const clock = new SteppedClock(1_700_000_000_000), random = seeded(seed);
  const services = new Practice({ clock, random, modes });
  const engine = new Engine({ clock, secret: SECRET, random, limits, call: call ? (c) => call(c, clock) : services.call });
  const send = async (event, sig) => { const body = JSON.stringify(event); return engine.receive({ body, signature: sig ?? (await sign(SECRET, body, Math.floor(clock.now() / 1000))) }); };
  return { clock, services, engine, send, job: (id) => engine.jobs.get(id) };
}
const order = (id) => ({ id, type: 'order.paid', data: { order: 'A1' } });
const ticket = (id, message, amount) => ({ id, type: 'ticket.opened', data: { message, amount } });

test('signature: accepts the real one, refuses wrong, old and missing ones', async () => {
  const s = await sign(SECRET, '{}', 1000);
  assert.equal(await verify(SECRET, '{}', s, 1000_000), null);
  assert.match(await verify('other', '{}', s, 1000_000), /match/);
  assert.match(await verify(SECRET, '{"a":1}', s, 1000_000), /match/);
  assert.match(await verify(SECRET, '{}', s, 2000_000), /old/);
  assert.match(await verify(SECRET, '{}', '', 1000_000), /missing/);
});
test('a healthy event runs every step once, in order', async () => {
  const seen = [];
  const { send, clock, job } = rig({ call: async (c) => { seen.push(c.key); } });
  assert.equal((await send(order('e1'))).status, 202);
  await clock.advance(10_000);
  assert.equal(job('e1').state, 'done');
  assert.deepEqual(seen, ['e1/stock.reserve', 'e1/courier.book', 'e1/email.receipt']);
});
test('forged and malformed events never enter the queue', async () => {
  const { send, engine } = rig();
  assert.equal((await send(order('e1'), 't=1,v1=00')).status, 401);
  const body = 'not json';
  assert.equal((await engine.receive({ body, signature: await sign(SECRET, body, engine.clock.now() / 1000) })).status, 400);
  assert.equal((await send({ id: 'x', type: 'order.paid' })).status, 400);
  assert.equal(engine.jobs.size, 0);
});
test('the same event twice, even at the same moment, is worked on once', async () => {
  const { send, clock, services } = rig();
  const r = await Promise.all([send(order('e1')), send(order('e1')), send(order('e1'))]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 200, 202]);
  await clock.advance(20_000);
  assert.equal(services.ledger.size, 3);
});
test('retries wait longer each time, then the event becomes a dead letter', async () => {
  const at = [];
  const { send, clock, job } = rig({ limits: { breakerAfter: 99 }, call: async (c, k) => { at.push(k.now()); throw new ServiceError('boom'); } });
  await send(order('e1'));
  await clock.advance(120_000);
  assert.equal(at.length, 5);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  gaps.forEach((g, i) => assert.ok(g >= 500 * 2 ** i && g <= 1000 * 2 ** i, `gap ${i} was ${g}`));
  assert.equal(job('e1').state, 'dead');
});
test('a permanent error is not retried', async () => {
  let n = 0;
  const { send, clock, job } = rig({ call: async () => { n++; throw new ServiceError('bad request', { retry: false }); } });
  await send(order('e1')); await clock.advance(60_000);
  assert.equal(n, 1); assert.equal(job('e1').state, 'dead');
});
test('a service that asks for time gets it', async () => {
  const at = [];
  const { send, clock } = rig({ call: async (c, k) => { at.push(k.now()); if (at.length === 1) throw new ServiceError('busy', { wait: 9000 }); } });
  await send(order('e1')); await clock.advance(30_000);
  assert.ok(at[1] - at[0] >= 9000);
});
test('lost replies do not cause double effects', async () => {
  const { send, clock, services, engine } = rig({ modes: { stock: 'mute', courier: 'mute', email: 'mute' }, limits: { tries: 30 } });
  for (let i = 0; i < 10; i++) await send(order('e' + i));
  await clock.advance(1_200_000);
  assert.equal([...engine.jobs.values()].filter((j) => j.state === 'done').length, 10);
  assert.equal(services.ledger.size, 30);
  assert.equal(services.twice, 0);
  assert.ok(engine.stats.repeats > 0);
});
test('replay continues from the step that failed', async () => {
  const seen = []; let broken = true;
  const { send, clock, job, engine } = rig({ call: async (c) => { seen.push(c.service); if (c.service === 'courier' && broken) throw new ServiceError('no', { retry: false }); } });
  await send(order('e1')); await clock.advance(10_000);
  assert.equal(job('e1').state, 'dead');
  broken = false;
  assert.equal(engine.replay('e1'), true);
  await clock.advance(10_000);
  assert.equal(job('e1').state, 'done');
  assert.deepEqual(seen, ['stock', 'courier', 'courier', 'email']);
});
test('a crash in the middle loses nothing and repeats nothing', async () => {
  for (let seed = 1; seed <= 15; seed++) {
    const { send, clock, services, engine } = rig({ seed, modes: { courier: 'flaky', email: 'mute' }, limits: { tries: 40 } });
    for (let i = 0; i < 12; i++) await send(order('e' + i));
    for (let i = 0; i < 6; i++) { await clock.advance(700 + seed * 130); engine.crash(); }
    await clock.advance(2_000_000);
    assert.equal(engine.stats.delivered, 12, `seed ${seed}`);
    assert.equal(services.ledger.size, 36);
    assert.equal(services.twice, 0);
  }
});
test('the journal is enough to start a new process', async () => {
  const a = rig({ modes: { stock: 'down' } });
  await a.send(order('e1')); await a.clock.advance(2000);
  const clock = new SteppedClock(a.clock.now()), services = new Practice({ clock, random: seeded(2) });
  const b = new Engine({ clock, secret: SECRET, random: seeded(2), call: services.call, journal: a.engine.journal() });
  await clock.advance(60_000);
  assert.equal(b.jobs.get('e1').state, 'done');
});
test('the breaker stops calls to a failing service, then lets one through', async () => {
  const at = []; let down = true;
  const { send, clock, engine } = rig({ limits: { tries: 50 }, call: async (c, k) => { at.push(k.now()); if (down) throw new ServiceError('down'); } });
  for (let i = 0; i < 8; i++) await send(order('e' + i));
  await clock.advance(11_000);
  const first = at.length;
  assert.ok(first <= 8, `${first} calls while failing`);
  down = false;
  await clock.advance(120_000);
  assert.equal(engine.stats.delivered, 8);
});
test('never more than four events at once', async () => {
  let now = 0, most = 0;
  const { send, clock } = rig({ call: (c, k) => new Promise((ok) => { most = Math.max(most, ++now); k.after(500, () => { now--; ok(); }); }) });
  for (let i = 0; i < 20; i++) await send(order('e' + i));
  await clock.advance(60_000);
  assert.equal(most, 4);
});
test('unknown types and broken tickets become dead letters, and can be fixed', async () => {
  const { send, clock, job, engine } = rig();
  await send({ id: 'u', type: 'moon.landed', data: {} });
  await send(ticket('t', 'Please refund my order'));
  await clock.advance(5000);
  assert.equal(job('u').state, 'dead'); assert.match(job('t').why, /amount/);
  engine.replay('t', { message: 'Please refund my order', amount: 900 });
  await clock.advance(20_000);
  assert.equal(job('t').state, 'done');
});
test('large refunds wait for a person', async () => {
  const { send, clock, job, engine, services } = rig();
  await send(ticket('big', 'I want my money back', 9000));
  await send(ticket('no', 'I want my money back', 9000));
  await clock.advance(60_000);
  assert.equal(job('big').state, 'person'); assert.equal(services.ledger.size, 0);
  engine.decide('big', true); engine.decide('no', false);
  await clock.advance(20_000);
  assert.equal(job('big').state, 'done'); assert.equal(job('no').state, 'closed');
  assert.equal(services.done('payments'), 1);
});
test('an unclear message goes to a person, and the agent learns from the answer', async () => {
  const { send, clock, job, engine } = rig();
  const text = 'The zip on the jacket jammed';
  await send(ticket('a', text)); await clock.advance(5000);
  assert.equal(job('a').state, 'person');
  assert.equal(engine.decide('a', 'nonsense'), false);
  assert.equal(engine.decide('a', 'delivery'), true);
  await send(ticket('b', 'Jacket zip jammed again')); await clock.advance(20_000);
  assert.equal(job('b').state, 'done');
  assert.equal(job('b').decision.label, 'delivery');
});
test('triage gets new wording right, or knows that it is unsure', () => {
  const t = new Triage();
  const cases = [['i want a refund for these headphones', 'refund'], ['my parcel still has not come', 'delivery'], ['app crashed with an error', 'bug'], ['forgot password', 'account'], ['charged twice on my card', 'refund'], ['the courier lost my package', 'delivery'], ['checkout page shows error', 'bug'], ['cannot log in to account', 'account'], ['tracking says delivered but nothing here', 'delivery'], ['need to change my email', 'account'], ['page will not load', 'bug'], ['give me my money back now', 'refund']];
  let wrong = 0, unsure = 0;
  for (const [text, label] of cases) { const [b] = t.predict(text); if (b.p < 0.6) unsure++; else if (b.label !== label) wrong++; }
  assert.equal(wrong, 0); assert.ok(unsure <= 2, `${unsure} unsure`);
  assert.ok(t.predict('purple elephants dance')[0].p < 0.6);
});
