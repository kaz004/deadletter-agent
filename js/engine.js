// The automation engine: verify, de-duplicate, decide, run, retry, give up safely.
// No DOM and no dependencies. The page and server.mjs use this same file.
import { verify } from './signature.js';
import { Triage, LABELS } from './triage.js';

export const LIMITS = {
  tries: 5,            // per step, before the event becomes a dead letter
  slots: 4,            // events worked on at once
  timeout: 3000,       // ms to wait for a service
  backoff: 1000,       // first retry delay; doubles each time
  backoffMax: 30000,
  breakerAfter: 4,     // failures in a row before a service is left alone
  breakerFor: 12000,
  sure: 0.6,           // below this, a person decides
  refundLimit: 5000,   // rupees; above this, a person approves
  keep: 200,           // finished events kept in the journal
};

const step = (service, action, label) => ({ service, action, label, status: 'todo', tries: 0 });
const PLANS = {
  'order.paid': () => [step('stock', 'reserve', 'Reserve stock'), step('courier', 'book', 'Book a courier'), step('email', 'receipt', 'Email the receipt')],
  'payment.failed': () => [step('email', 'retry-link', 'Email a payment link'), step('tracker', 'follow-up', 'Create a follow-up task')],
  'ticket.opened': null, // depends on what the message says
};
const TICKET = {
  refund: () => [step('payments', 'refund', 'Refund the payment'), step('email', 'refund-sent', 'Email the customer')],
  delivery: () => [step('courier', 'trace', 'Trace the parcel'), step('email', 'delivery-update', 'Email the customer')],
  bug: () => [step('tracker', 'issue', 'Open an issue'), step('email', 'thanks', 'Email the customer')],
  account: () => [step('email', 'account-link', 'Email a secure account link')],
};
export const TYPES = Object.keys(PLANS);

// A failed call. retry: false means that trying again cannot help.
export class ServiceError extends Error {
  constructor(message, { retry = true, wait = 0 } = {}) { super(message); this.retry = retry; this.wait = wait; }
}

export class Engine {
  constructor({ clock, secret, call, random = Math.random, limits = {}, journal = null, onChange = () => {} }) {
    Object.assign(this, { clock, secret, call, random, onChange, limits: { ...LIMITS, ...limits } });
    this.life = 0; // goes up on every crash, so replies meant for a dead worker are ignored
    this.#load(journal);
    this.#pump();
  }

  /* ---------- receiving ---------- */

  // Returns the HTTP answer that the sender should get.
  async receive({ body, signature }) {
    const bad = await verify(this.secret, body, signature, this.clock.now());
    if (bad) { this.stats.forged++; this.#changed(); return { status: 401, message: bad }; }
    let event;
    try { event = JSON.parse(body); } catch { return { status: 400, message: 'The body is not JSON' }; }
    if (!event || typeof event.id !== 'string' || !event.id || typeof event.type !== 'string' || !event.data || typeof event.data !== 'object') return { status: 400, message: 'An event needs an id, a type and data' };
    if (this.seen.has(event.id)) {
      this.stats.duplicates++;
      const job = this.jobs.get(event.id);
      if (job) this.#log(job, 'The same event arrived again. Ignored.');
      this.#changed();
      return { status: 200, message: 'Already received' };
    }
    this.seen.add(event.id);
    const job = { id: event.id, type: event.type, data: event.data, state: 'queued', steps: [], at: this.clock.now(), log: [] };
    this.jobs.set(job.id, job);
    this.stats.received++;
    this.#log(job, 'Arrived with a valid signature.');
    this.#changed();
    this.#pump();
    return { status: 202, message: 'Accepted' };
  }

  /* ---------- deciding ---------- */

  #plan(job) {
    if (job.steps.length) return true;
    if (!Object.hasOwn(PLANS, job.type)) return this.#bury(job, `Nothing handles “${job.type}” events.`);
    if (job.type !== 'ticket.opened') { job.steps = PLANS[job.type](); return true; }
    if (typeof job.data.message !== 'string' || !job.data.message.trim()) return this.#bury(job, 'The ticket has no message.');
    if (!job.decision) {
      const [best, second] = this.triage.predict(job.data.message);
      job.guess = [best, second];
      const pct = Math.round(best.p * 100);
      if (best.p < this.limits.sure) return this.#ask(job, 'label', `Not sure what this is about (${LABELS[best.label]}, ${pct}% sure).`);
      job.decision = { label: best.label, by: 'agent', p: best.p };
      this.#log(job, `Read as: ${LABELS[best.label]}, ${pct}% sure.`);
    }
    if (job.decision.label === 'refund' && !job.decision.approved) {
      const amount = Number(job.data.amount);
      if (!(amount > 0)) return this.#bury(job, 'The refund has no valid amount.');
      if (amount > this.limits.refundLimit) return this.#ask(job, 'refund', `A refund of ₹${amount.toLocaleString('en-IN')} is above the ₹${this.limits.refundLimit.toLocaleString('en-IN')} limit.`);
    }
    job.steps = TICKET[job.decision.label]();
    return true;
  }
  #ask(job, kind, why) { job.state = 'person'; job.ask = { kind, why }; this.#log(job, why + ' Waiting for a person.', 'ask'); return false; }

  // A person answers. For a label: one of LABELS. For a refund: true or false.
  decide(id, answer) {
    const job = this.jobs.get(id);
    if (job?.state !== 'person') return false;
    if (job.ask.kind === 'label') {
      if (!Object.hasOwn(LABELS, answer)) return false;
      job.decision = { label: answer, by: 'person' };
      this.triage.learn(job.data.message, answer);
      this.stats.learned++;
      this.#log(job, `A person chose: ${LABELS[answer]}. The agent learned from it.`);
    } else if (answer) { job.decision.approved = true; this.#log(job, 'A person approved the refund.'); }
    else { job.ask = null; job.state = 'closed'; job.doneAt = this.clock.now(); this.#log(job, 'A person declined the refund. Closed.'); this.#changed(); return true; }
    job.ask = null; job.state = 'queued';
    this.#changed(); this.#pump();
    return true;
  }

  /* ---------- running ---------- */

  #pump() {
    let free = this.limits.slots - [...this.jobs.values()].filter((j) => j.state === 'running').length;
    for (const job of this.jobs.values()) {
      if (free <= 0) break;
      if (job.state !== 'queued') continue;
      job.state = 'running'; free--;
      this.#work(job, this.life);
    }
    this.#changed();
  }

  async #work(job, life) {
    if (!this.#plan(job)) { this.#changed(); await null; if (life === this.life) this.#pump(); return; }
    for (const s of job.steps) {
      if (s.status === 'done') continue; // a checkpoint from before a retry or a crash
      const breaker = this.breakers[s.service] ??= { fails: 0, until: 0 };
      const now = this.clock.now();
      if (breaker.until > now || breaker.trial) {
        this.#wait(job, Math.max(breaker.until - now, 500) + this.random() * 1500, `The ${s.service} service is being left alone. Waiting.`);
        return this.#pump();
      }
      if (breaker.until) breaker.trial = true; // the pause is over: let one call through
      s.status = 'now'; s.tries++;
      this.#changed();
      try {
        // The key stays the same for every try, so a service can recognise a repeat.
        const result = await this.#withTimeout(this.call({ service: s.service, action: s.action, data: job.data, key: `${job.id}/${s.service}.${s.action}` }));
        if (life !== this.life) return;
        breaker.fails = 0; breaker.until = 0; breaker.trial = false;
        s.status = 'done';
        this.#log(job, `${s.label}: done${result?.repeat ? '. It had already happened, so it was not done twice' : ''}.`, 'ok');
        if (result?.repeat) this.stats.repeats++;
        this.#changed();
      } catch (e) {
        if (life !== this.life) return;
        s.status = 'todo';
        const retry = e.retry !== false;
        if (retry) {
          breaker.fails++;
          if (breaker.trial || breaker.fails >= this.limits.breakerAfter) { breaker.until = this.clock.now() + this.limits.breakerFor; breaker.fails = 0; }
        }
        breaker.trial = false;
        if (!retry) this.#bury(job, `${s.label}: ${e.message}. Trying again would not help.`);
        else if (s.tries >= this.limits.tries) this.#bury(job, `${s.label}: ${e.message}. Gave up after ${s.tries} tries.`);
        else {
          const cap = Math.min(this.limits.backoffMax, this.limits.backoff * 2 ** (s.tries - 1));
          const delay = Math.max(e.wait || 0, cap / 2 + (this.random() * cap) / 2);
          this.stats.retries++;
          this.#wait(job, delay, `${s.label}: ${e.message}. Try ${s.tries + 1} of ${this.limits.tries} in ${(delay / 1000).toFixed(1)} s.`);
        }
        return this.#pump();
      }
    }
    job.state = 'done'; job.doneAt = this.clock.now();
    this.stats.delivered++;
    this.#log(job, 'All steps finished.', 'ok');
    this.#trim();
    this.#pump();
  }

  #withTimeout(promise) {
    return new Promise((ok, no) => {
      const timer = this.clock.after(this.limits.timeout, () => no(new ServiceError(`no reply after ${this.limits.timeout / 1000} s`)));
      promise.then(ok, no).finally(() => this.clock.cancel(timer));
    });
  }
  #wait(job, ms, why) {
    job.state = 'waiting'; job.nextAt = this.clock.now() + ms;
    this.#log(job, why, 'wait');
    this.#wake(job, this.life);
  }
  #wake(job, life) {
    this.clock.after(job.nextAt - this.clock.now(), () => {
      if (life !== this.life || job.state !== 'waiting' || this.jobs.get(job.id) !== job) return;
      job.state = 'queued'; job.nextAt = null; this.#pump();
    });
  }

  /* ---------- dead letters ---------- */

  #bury(job, why) { job.state = 'dead'; job.why = why; job.doneAt = this.clock.now(); this.stats.dead++; this.#log(job, why + ' Moved to dead letters.', 'bad'); return false; }

  // Put a dead letter back in the queue. Finished steps stay finished.
  replay(id, data) {
    const job = this.jobs.get(id);
    if (job?.state !== 'dead') return false;
    if (data) { job.data = data; if (!job.steps.some((s) => s.status === 'done')) { job.steps = []; if (job.decision?.by !== 'person') job.decision = null; } }
    for (const s of job.steps) s.tries = 0;
    job.why = null; job.doneAt = null; job.state = 'queued';
    this.stats.dead--; this.stats.replayed++;
    this.#log(job, data ? 'A person edited the data and sent it again.' : 'A person sent it again.');
    this.#pump();
    return true;
  }
  replayAll() { let n = 0; for (const j of [...this.jobs.values()]) if (j.state === 'dead' && this.replay(j.id)) n++; return n; }
  discard(id) {
    const job = this.jobs.get(id);
    if (job?.state !== 'dead') return false;
    job.state = 'closed'; this.stats.dead--; this.#log(job, 'A person threw it away.'); this.#changed();
    return true;
  }

  /* ---------- journal ---------- */

  // Everything needed to carry on after a crash, as plain JSON.
  journal() { return JSON.stringify({ v: 1, jobs: [...this.jobs.values()], seen: [...this.seen], stats: this.stats, breakers: this.breakers, learned: this.triage.extra }); }

  // Lose everything in memory, then rebuild from the journal, as a new process would.
  crash() {
    const saved = this.journal();
    this.life++;
    this.#load(saved, true);
    this.#pump();
  }

  #load(journal, crashed = false) {
    const j = journal ? JSON.parse(journal) : {};
    this.jobs = new Map((j.jobs || []).map((x) => [x.id, x]));
    this.seen = new Set(j.seen || []);
    this.stats = { received: 0, delivered: 0, retries: 0, duplicates: 0, forged: 0, repeats: 0, dead: 0, replayed: 0, learned: 0, ...j.stats };
    this.breakers = j.breakers || {};
    for (const b of Object.values(this.breakers)) b.trial = false;
    this.triage = new Triage(j.learned || []);
    for (const job of this.jobs.values()) {
      if (job.state === 'running') {
        // A step that was under way may or may not have happened. Run it again with the same key.
        for (const s of job.steps) if (s.status === 'now') { s.status = 'todo'; s.tries = Math.max(0, s.tries - 1); }
        job.state = 'queued';
        this.#log(job, crashed ? 'The worker crashed. Picked up again from the last finished step.' : 'Picked up again after a restart.', 'wait');
      }
      if (job.state === 'waiting') this.#wake(job, this.life);
    }
  }
  #trim() {
    const done = [...this.jobs.values()].filter((j) => j.state === 'done' || j.state === 'closed');
    for (const j of done.slice(0, Math.max(0, done.length - this.limits.keep))) this.jobs.delete(j.id);
    if (this.seen.size > 10000) this.seen = new Set([...this.seen].slice(-8000));
  }
  #log(job, text, kind = '') { job.log.push({ t: this.clock.now(), text, kind }); }
  #changed() { this.onChange(this); }
}
