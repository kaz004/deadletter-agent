// Decides what a support message is about. A naive Bayes text classifier, trained
// right here on the examples below. When it is unsure it says so, a person decides,
// and that decision becomes a new example.

export const LABELS = { refund: 'Refund', delivery: 'Delivery problem', bug: 'Something is broken', account: 'Account help' };

const EXAMPLES = {
  refund: ['I want my money back', 'Please refund my order', 'I was charged twice for the same thing', 'The item is not what I ordered, I want a refund', 'Cancel my order and return the payment', 'You took money from my card two times', 'How do I return this and get my money back', 'I am not happy with it and want a refund', 'Reverse the charge on my card please', 'I returned the shoes last week but the money has not come back', 'Wrong amount was charged, please pay back the difference', 'I would like to send this back for a full refund'],
  delivery: ['Where is my parcel', 'My order has not arrived yet', 'The package is late', 'Tracking has not moved for five days', 'The courier left it at the wrong address', 'It says delivered but I have nothing', 'When will my order ship', 'Can you change the delivery address', 'The box arrived damaged by the courier', 'Still waiting for my shipment', 'The driver never came to my house', 'Is my parcel lost'],
  bug: ['The app crashes when I open it', 'I get an error on the checkout page', 'The button does nothing when I click it', 'The website is not loading', 'The page is blank after I log in', 'Search shows an error message', 'The app freezes on my phone', 'Images are not loading on the site', 'The screen goes white after the update', 'The coupon box is broken and shows an error', 'The app keeps closing by itself', 'Your site is very slow and times out'],
  account: ['I forgot my password', 'How do I change my email address', 'I cannot log in to my account', 'Please delete my account', 'Reset my password please', 'I want to update my phone number', 'My account is locked', 'I did not get the login code', 'Someone else is using my account', 'How do I change my username', 'Turn off the newsletter emails for my account', 'I need to verify my account'],
};
const SMALL = new Set('a an the is it its i my me to of on in at and or for this that was be been am are has have had not do does did but with from your you please can how when what'.split(' '));

export function words(text) {
  const w = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map((x) => (x.length > 3 ? x.replace(/(ing|ed|es|s)$/, '') : x));
  const big = w.filter((x) => !SMALL.has(x));
  return [...big, ...big.slice(1).map((x, i) => big[i] + '_' + x)];
}

export class Triage {
  constructor(extra = []) {
    this.extra = [];
    this.count = Object.fromEntries(Object.keys(LABELS).map((l) => [l, new Map()]));
    this.total = Object.fromEntries(Object.keys(LABELS).map((l) => [l, 0]));
    this.vocab = new Set();
    for (const [label, list] of Object.entries(EXAMPLES)) for (const t of list) this.#add(t, label);
    for (const [t, l] of extra) this.learn(t, l);
  }
  #add(text, label) {
    for (const w of words(text)) { this.count[label].set(w, (this.count[label].get(w) || 0) + 1); this.total[label]++; this.vocab.add(w); }
  }
  learn(text, label) {
    if (!LABELS[label]) throw new Error('Unknown label');
    this.extra.push([text, label]);
    for (let i = 0; i < 3; i++) this.#add(text, label); // a person's decision counts more than a starter example
  }
  predict(text) {
    const w = words(text).filter((x) => this.vocab.has(x));
    const raw = Object.keys(LABELS).map((label) => {
      let s = 0;
      for (const x of w) s += Math.log(((this.count[label].get(x) || 0) + 0.3) / (this.total[label] + 0.3 * this.vocab.size));
      return [label, s];
    });
    const top = Math.max(...raw.map((r) => r[1]));
    const e = raw.map(([l, s]) => [l, Math.exp((s - top) * 0.6)]); // softened: naive Bayes is overconfident
    const sum = e.reduce((a, [, v]) => a + v, 0);
    return e.map(([label, v]) => ({ label, p: v / sum })).sort((a, b) => b.p - a.p);
  }
}
