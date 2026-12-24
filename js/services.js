// Practice services that you can break on purpose. Each one keeps a ledger of what
// it really did, so the page can prove that nothing happened twice.
import { ServiceError } from './engine.js';

export const SERVICES = { payments: 'Payments', stock: 'Stock', courier: 'Courier', email: 'Email', tracker: 'Task tracker' };
export const MODES = {
  ok: 'Working',
  flaky: 'Fails half the time',
  busy: 'Busy, asks to wait',
  mute: 'Works, never replies',
  down: 'Down',
  reject: 'Rejects everything',
};

export class Practice {
  constructor({ clock, random = Math.random, modes = {}, ledger = [] }) {
    Object.assign(this, { clock, random });
    this.modes = { ...Object.fromEntries(Object.keys(SERVICES).map((s) => [s, 'ok'])), ...modes };
    this.ledger = new Map(ledger); // key -> { service, times }
  }
  call = ({ service, action, key }) => new Promise((ok, no) => {
    const mode = this.modes[service];
    this.clock.after(350 + this.random() * 900, () => {
      if (mode === 'down') return no(new ServiceError('the service is down (503)'));
      if (mode === 'busy' && this.random() < 0.7) return no(new ServiceError('too many requests (429)', { wait: 4000 }));
      if (mode === 'reject') return no(new ServiceError('the request was rejected (400)', { retry: false }));
      if (mode === 'flaky' && this.random() < 0.5) return no(new ServiceError('the service failed (500)'));
      const before = this.ledger.get(key);
      // The key is what makes a repeat safe: seen before means report it, do not redo it.
      if (!before) this.ledger.set(key, { service, action, times: 1 });
      if (mode === 'mute' && this.random() < 0.7) return; // it happened, but the reply is lost
      ok({ repeat: !!before });
    });
  });
  done(service) { let n = 0; for (const e of this.ledger.values()) if (e.service === service) n += e.times; return n; }
  get twice() { let n = 0; for (const e of this.ledger.values()) if (e.times > 1) n++; return n; }
}
