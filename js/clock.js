// The engine never reads the time or sets a timer itself. It is handed a clock,
// so tests can run ten minutes of retries in a few milliseconds.

export class SteppedClock {
  constructor(start = 0) { this.t = start; this.timers = []; this.seq = 0; }
  now() { return this.t; }
  after(ms, fn) { const timer = { at: this.t + Math.max(0, ms), n: this.seq++, fn }; this.timers.push(timer); return timer; }
  cancel(timer) { const i = this.timers.indexOf(timer); if (i >= 0) this.timers.splice(i, 1); }
  async advance(ms) {
    const end = this.t + ms;
    await settle();
    for (;;) {
      let next = null;
      for (const x of this.timers) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.n < next.n))) next = x;
      if (!next) break;
      this.cancel(next);
      this.t = Math.max(this.t, next.at);
      next.fn();
      await settle();
    }
    this.t = end;
  }
}
const settle = async () => { for (let i = 0; i < 12; i++) await null; };

export const realClock = { now: () => Date.now(), after: (ms, fn) => setTimeout(fn, ms), cancel: (t) => clearTimeout(t) };

// Small seeded random generator, so that runs can be repeated.
export function seeded(a) {
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
