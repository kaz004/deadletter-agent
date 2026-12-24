import { Engine } from './engine.js';
import { Practice, SERVICES, MODES } from './services.js';
import { SteppedClock, seeded } from './clock.js';
import { LABELS } from './triage.js';
import { sign } from './signature.js';
import { sampleEvent, TICKETS } from './samples.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const SECRET = 'practice-secret'; // signs the made-up events in this page; a real server reads its own from the environment
const LANES = [['queued', 'Arrived'], ['running', 'Being worked on'], ['waiting', 'Waiting to retry'], ['person', 'Needs a person'], ['done', 'Finished'], ['dead', 'Dead letters']];
const TYPE = { 'order.paid': ['Order paid', 'order'], 'payment.failed': ['Payment failed', 'payment'], 'ticket.opened': ['Support ticket', 'ticket'] };
const STATE = { queued: 'Arrived', running: 'Being worked on', waiting: 'Waiting to retry', person: 'Needs a person', done: 'Finished', dead: 'Dead letter', closed: 'Closed' };
const still = matchMedia('(prefers-reduced-motion: reduce)');
const KEY = 'deadletter.v1';

let clock, services, engine, sent = 0, speed = 1, picked = null, dirty = true, nextSample = 0, editing = false;
const random = Math.random;

/* ---------- set up ---------- */
function build(saved, rnd = random) {
  clock = new SteppedClock(Math.max(saved?.now ?? 0, Date.now()));
  services = new Practice({ clock, random: rnd, modes: saved?.modes, ledger: saved?.ledger });
  engine = new Engine({ clock, secret: SECRET, random: rnd, call: services.call, journal: saved?.journal, onChange: () => { dirty = true; } });
  sent = saved?.sent ?? 0;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ now: clock.now(), modes: services.modes, ledger: [...services.ledger], journal: engine.journal(), sent, traffic: $('traffic').checked })); } catch { /* private window or full */ }
}
async function send(event, { forged = false } = {}) {
  const body = JSON.stringify(event);
  const signature = await sign(forged ? 'someone-else' : SECRET, body, Math.floor(clock.now() / 1000));
  return engine.receive({ body, signature });
}
// The page opens after 40 seconds of real engine time with two services misbehaving.
async function warmUp() {
  const rnd = seeded(11);
  build(null, rnd);
  clock.t -= 46_000;
  services.modes.courier = 'flaky'; services.modes.email = 'busy';
  for (let i = 0; i < 17; i++) {
    const e = sampleEvent(sent++, rnd);
    await send(e);
    if (i === 5) await send(e);
    if (i === 8) await send({ id: 'evt_unknown1', type: 'subscription.renewed', data: { customer: 'Meera', plan: 'yearly' } });
    if (i === 10) services.modes.tracker = 'reject';
    await clock.advance(2100 + rnd() * 900);
  }
  services.modes.tracker = 'ok';
  services.random = engine.random = random;
  picked = [...engine.jobs.values()].find((j) => j.state === 'person')?.id ?? [...engine.jobs.keys()].at(-1);
}

/* ---------- drawing ---------- */
const kind = (job) => TYPE[job.type] || [job.type, 'other'];
const envelopes = new Map();
function envelope(job) {
  let b = envelopes.get(job.id);
  if (!b) {
    b = el('button', { type: 'button', className: 'env' });
    b.innerHTML = `<svg viewBox="0 0 62 42" aria-hidden="true"><path d="M1.5 2 31 23 60.5 2" fill="none" stroke="#c3cadb" stroke-width="1.5"/><rect x="46" y="4" width="12" height="14" rx="1" fill="var(--${kind(job)[1]})" stroke="#fff" stroke-width="1.5"/></svg><i></i>`;
    b.onclick = () => { pick(job.id); if (innerWidth <= 1180) $('detail').scrollIntoView({ behavior: still.matches ? 'auto' : 'smooth', block: 'start' }); };
    envelopes.set(job.id, b);
  }
  const pips = job.steps.map((s) => s.status).join();
  if (b.dataset.pips !== pips) { b.dataset.pips = pips; b.querySelector('i').replaceChildren(...job.steps.map((s) => el('span', { className: s.status }))); }
  b.setAttribute('aria-label', `${kind(job)[0]}, ${STATE[job.state]}${job.data.message ? `: ${job.data.message}` : job.data.order ? `, order ${job.data.order}` : ''}`);
  b.title = `${kind(job)[0]}${job.data.message ? `: ${job.data.message}` : job.data.order ? ` ${job.data.order}` : ''}`;
  b.setAttribute('aria-pressed', job.id === picked);
  return b;
}
const piles = {};
$('lanes').append(...LANES.map(([id, name]) => {
  const count = el('b', { textContent: '0' }), pile = el('div', { className: 'pile' });
  piles[id] = { count, pile };
  return el('section', { className: `lane ${id}` }, el('header', {}, el('h2', { textContent: name }), count), pile);
}));
const EMPTY = { queued: 'Nothing waiting', running: 'Idle', waiting: 'No retries', person: 'No questions', done: 'Nothing yet', dead: 'None. Every event got through.' };

function drawBoard() {
  const jobs = [...engine.jobs.values()], before = new Map(), focus = document.activeElement;
  for (const [id, b] of envelopes) { if (b.isConnected) before.set(id, b.getBoundingClientRect()); if (!engine.jobs.has(id)) envelopes.delete(id); }
  for (const [state] of LANES) {
    const { count, pile } = piles[state];
    let list = jobs.filter((j) => j.state === state);
    const total = state === 'done' ? engine.stats.delivered : list.length;
    if (state === 'done') list = list.sort((a, b) => b.doneAt - a.doneAt);
    const room = Math.max(2, Math.floor((pile.clientWidth + 2) / 70) * Math.max(1, Math.floor((pile.clientHeight + 2) / 50)));
    const show = list.slice(0, list.length > room ? room - 1 : room);
    if (!show.some((j) => j.id === picked)) { const p = list.find((j) => j.id === picked); if (p) show[show.length - 1] = p; }
    const want = show.map(envelope);
    if (list.length > show.length) want.push(el('span', { className: 'more-n', textContent: `+${list.length - show.length}` }));
    if (!want.length) want.push(el('p', { className: 'none', textContent: EMPTY[state] }));
    const have = [...pile.childNodes];
    if (have.length !== want.length || want.some((n, i) => n !== have[i])) pile.replaceChildren(...want);
    count.textContent = total;
  }
  if (focus?.classList?.contains('env') && focus.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
  if (!still.matches && speed <= 1) for (const [id, b] of envelopes) {
    if (!b.isConnected) continue;
    const a = before.get(id), z = b.getBoundingClientRect();
    if (a && (Math.abs(a.x - z.x) > 1 || Math.abs(a.y - z.y) > 1)) b.animate([{ transform: `translate(${a.x - z.x}px,${a.y - z.y}px)`, zIndex: 3 }, { transform: 'none', zIndex: 3 }], { duration: 420, easing: 'cubic-bezier(.23,1,.32,1)' });
    else if (!a) b.animate([{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
  }
  const s = engine.stats, twice = services.twice;
  const row = (n, label, cls = '') => el('div', { className: cls }, el('dt', { textContent: label }), el('dd', { textContent: n.toLocaleString('en') }));
  $('tally').replaceChildren(row(s.retries, 'retries'), row(s.duplicates, 'duplicates ignored'), row(s.forged, 'forgeries refused'), row(s.repeats, 'repeats caught by a service'), row(twice, 'things done twice', `proof${twice ? ' broken' : ''}`));
}

const svcRows = {};
$('services').append(...Object.entries(SERVICES).map(([id, name]) => {
  const note = el('small');
  const select = el('select', { id: `svc-${id}`, onchange: () => { services.modes[id] = select.value; dirty = true; } }, ...Object.entries(MODES).map(([v, t]) => el('option', { value: v, textContent: t })));
  const label = el('label', { textContent: name }, note);
  label.htmlFor = select.id;
  svcRows[id] = { select, note };
  return el('div', { className: 'svc' }, label, select);
}));
function drawServices() {
  for (const [id, { select, note }] of Object.entries(svcRows)) {
    if (select.value !== services.modes[id]) select.value = services.modes[id];
    select.classList.toggle('off', services.modes[id] !== 'ok');
    const rest = (engine.breakers[id]?.until || 0) - clock.now();
    note.className = rest > 0 ? 'rest' : '';
    note.textContent = rest > 0 ? `Left alone for ${Math.ceil(rest / 1000)} s` : `${services.done(id).toLocaleString('en')} done`;
  }
}

let shown = '';
function drawDetail() {
  const job = engine.jobs.get(picked), box = $('detail');
  const stamp = job ? `${job.id}|${job.state}|${job.log.length}|${job.steps.map((s) => s.status + s.tries)}|${editing}` : 'none';
  if (stamp === shown || (editing && job?.state === 'dead' && shown.endsWith('|true') && shown.startsWith(job.id))) return;
  shown = stamp;
  if (!job) { box.replaceChildren(el('h2', { textContent: 'No event selected' }), el('p', { className: 'blank', textContent: 'Choose an envelope on the board to see every step the agent took with it.' })); return; }
  const act = box.contains(document.activeElement);
  const { message, amount, ...rest } = job.data;
  const parts = [el('header', {}, el('div', {}, el('h2', { textContent: kind(job)[0] }), el('p', { className: 'id', textContent: job.id })), el('span', { className: `state ${job.state}`, textContent: STATE[job.state] }))];
  const facts = [rest.customer, rest.order && `order ${rest.order}`, Number(amount) > 0 && `₹${Number(amount).toLocaleString('en-IN')}`].filter(Boolean).join(', ');
  if (message) parts.push(el('blockquote', { textContent: message }));
  if (facts) parts.push(el('p', { className: message ? '' : 'sub', textContent: facts }));
  if (job.state === 'person') {
    const opts = job.ask.kind === 'label'
      ? Object.entries(LABELS).map(([k, t]) => el('button', { type: 'button', textContent: t, onclick: () => { engine.decide(job.id, k); refocus(); } }))
      : [['Approve the refund', true], ['Decline', false]].map(([t, v]) => el('button', { type: 'button', textContent: t, onclick: () => { engine.decide(job.id, v); refocus(); } }));
    parts.push(el('div', { className: 'choice' }, el('p', { textContent: job.ask.why + (job.ask.kind === 'label' ? ' What is it?' : '') }), el('div', {}, ...opts)));
  }
  if (job.state === 'dead') {
    parts.push(el('div', { className: 'choice bad' }, el('p', { textContent: job.why }), el('div', {},
      el('button', { type: 'button', textContent: 'Send again', onclick: () => { editing = false; engine.replay(job.id); refocus(); } }),
      el('button', { type: 'button', textContent: 'Edit the data', onclick: () => { editing = true; draw(true); $('edit')?.focus(); } }),
      el('button', { type: 'button', className: 'quiet', textContent: 'Throw away', onclick: () => { editing = false; engine.discard(job.id); refocus(); } }))));
    if (editing) {
      const area = el('textarea', { id: 'edit', value: JSON.stringify(job.data, null, 2), spellcheck: false }), err = el('p', { className: 'error' });
      err.setAttribute('role', 'alert');
      const label = el('h3', {}, el('label', { textContent: 'Event data, as JSON', htmlFor: 'edit' }));
      parts.push(label, area, err, el('button', { type: 'button', className: 'main', textContent: 'Save and send again', onclick: () => {
        try { const d = JSON.parse(area.value); if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(); editing = false; engine.replay(job.id, d); refocus(); } catch { err.textContent = 'This is not a valid JSON object. Check the quotes and commas.'; area.focus(); }
      } }));
    }
  }
  if (job.steps.length) parts.push(el('ol', { className: 'steps' }, ...job.steps.map((s) => {
    const bad = job.state === 'dead' && s.status !== 'done' && s.tries > 0;
    return el('li', { className: bad ? 'bad' : s.status }, s.label, el('small', { textContent: s.status === 'done' ? (s.tries > 1 ? `Done after ${s.tries} tries` : 'Done') : s.status === 'now' ? `Try ${s.tries}` : bad ? 'Failed' : s.tries ? `Tried ${s.tries}` : 'Not started' }));
  })));
  parts.push(el('h3', { textContent: 'What happened' }), el('ol', { className: 'log' }, ...[...job.log].reverse().map((l) => el('li', { className: l.kind }, el('time', { textContent: new Date(l.t).toLocaleTimeString('en-GB') }), el('span', { textContent: l.text })))));
  box.replaceChildren(...parts);
  if (act && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
}
const refocus = () => { draw(true); $('detail').focus({ preventScroll: true }); };
function pick(id) { picked = id; editing = false; draw(true); }
function draw(force) { if (force) dirty = true; if (dirty) { dirty = false; drawBoard(); drawDetail(); } drawServices(); }

/* ---------- controls ---------- */
function setSpeed(v) { speed = v; for (const b of document.querySelectorAll('[data-speed]')) b.setAttribute('aria-pressed', Number(b.dataset.speed) === v); }
for (const b of document.querySelectorAll('[data-speed]')) b.onclick = () => setSpeed(Number(b.dataset.speed));
const say = (status, text) => $('reply').replaceChildren(...(status ? [el('b', { textContent: `Answered ${status}. ` })] : []), text);
const wake = () => { if (!speed) setSpeed(1); };

const fields = () => { $('ticket-fields').hidden = $('type').value !== 'ticket.opened'; $('form-error').textContent = ''; };
$('type').onchange = fields;
let draft = 1;
const fresh = () => { [$('message').value, $('amount').value] = TICKETS[draft++ % TICKETS.length]; if (!Number($('amount').value)) $('amount').value = ''; };
function fromForm() {
  const base = sampleEvent(sent++, random), type = $('type').value;
  if (type !== 'ticket.opened') return { ...base, type, data: { order: `N-${4100 + sent}`, customer: base.data.customer, amount: 1250 } };
  const message = $('message').value.trim(), raw = $('amount').value.replace(/[,\s₹]/g, '');
  if (!message) { $('form-error').textContent = 'Write what the customer said.'; $('message').focus(); return null; }
  if (raw && !/^\d+(\.\d+)?$/.test(raw)) { $('form-error').textContent = 'Use digits only for the amount.'; $('amount').focus(); return null; }
  $('form-error').textContent = '';
  return { ...base, type, data: { customer: base.data.customer, message, amount: Number(raw || 0) } };
}
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const ev = fromForm(); if (!ev) return;
  wake();
  const r = await send(ev); say(r.status, 'The event is signed, saved and queued. It is selected on the board.');
  pick(ev.id); if (ev.type === 'ticket.opened') fresh();
};
$('twice').onclick = async () => {
  const ev = fromForm(); if (!ev) return;
  wake();
  const r = await Promise.all([send(ev), send(ev), send(ev)]);
  say(r.map((x) => x.status).sort((a, b) => b - a).join(', '), 'Three copies, one accepted. The agent works on it once.');
  pick(ev.id);
};
$('forge').onclick = async () => { const ev = fromForm(); if (!ev) return; const r = await send(ev, { forged: true }); say(r.status, `${r.message}, so the event never entered the queue.`); draw(true); };
$('burst').onclick = async () => { wake(); for (let i = 0; i < 20; i++) await send(sampleEvent(sent++, random)); say(202, 'Twenty events accepted. The agent works on four at a time.'); draw(true); };
$('fix').onclick = () => { for (const s of Object.keys(SERVICES)) services.modes[s] = 'ok'; draw(true); };
$('replay-all').onclick = () => { wake(); const n = engine.replayAll(); say('', n ? `Sent ${n} dead ${n === 1 ? 'letter' : 'letters'} again. Steps that had finished are skipped.` : 'There are no dead letters to send again.'); draw(true); };
$('crash').onclick = () => {
  const busy = [...engine.jobs.values()].filter((j) => j.state === 'running').length;
  engine.crash(); wake();
  say('', `The worker lost its memory and restarted from its journal. ${busy ? `${busy} unfinished ${busy === 1 ? 'event was' : 'events were'} picked up again.` : 'Nothing was running at the time.'}`);
  const board = document.querySelector('.board'); board.classList.add('crashed'); setTimeout(() => board.classList.remove('crashed'), 450);
  draw(true);
};
$('reset').onclick = async () => {
  if ($('reset').dataset.sure) { delete $('reset').dataset.sure; $('reset').textContent = 'Start over'; envelopes.clear(); shown = ''; editing = false; await warmUp(); say('', ''); draw(true); save(); return; }
  $('reset').dataset.sure = 1; $('reset').textContent = 'Erase everything and start over?';
  setTimeout(() => { delete $('reset').dataset.sure; $('reset').textContent = 'Start over'; }, 4000);
};
$('traffic').onchange = save;

/* ---------- run ---------- */
let saved = null;
try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* start fresh */ }
try { if (saved?.journal) { build(saved); $('traffic').checked = saved.traffic !== false; picked = [...engine.jobs.values()].findLast((j) => ['person', 'dead'].includes(j.state))?.id ?? [...engine.jobs.keys()].at(-1); } else await warmUp(); }
catch { envelopes.clear(); await warmUp(); }
fields(); fresh(); setSpeed(1);

let last = performance.now(), turn = false, lastSave = 0;
async function tick() {
  if (turn) return;
  turn = true;
  try {
    const now = performance.now(), dt = Math.min(now - last, 1500); last = now;
    if (speed) {
      await clock.advance(dt * speed);
      if ($('traffic').checked && clock.now() > nextSample) {
        // Hold the samples while a pile is waiting for the reader.
        const open = [...engine.jobs.values()].filter((j) => !['done', 'closed'].includes(j.state)).length;
        if (nextSample && open < 14) await send(sampleEvent(sent++, random));
        nextSample = clock.now() + 3000 + random() * 3000;
      }
    }
    draw();
    if (now - lastSave > 2000) { lastSave = now; save(); }
  } finally { turn = false; }
}
draw(true);
setInterval(tick, 100);
addEventListener('pagehide', save);
new ResizeObserver(() => draw(true)).observe($('lanes'));
if (new URLSearchParams(location.search).has('test')) globalThis.deadletter = { get engine() { return engine; }, get services() { return services; }, get clock() { return clock; } };
