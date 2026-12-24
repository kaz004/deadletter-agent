// Made-up traffic for the page.
export const TICKETS = [
  ['Where is my parcel? It has not arrived', 1299], ['I was charged twice, please refund one', 2450], ['The app crashes when I open my orders', 0],
  ['I forgot my password and cannot log in', 0], ['I want my money back for this sofa', 18900], ['The courier left the package at the wrong address', 899],
  ['Hello, is anyone there?', 0], ['Please return the payment for my cancelled order', 740], ['The checkout page shows an error', 0],
  ['Can I still swap the blue one for green?', 1599], ['Tracking has not moved for a week', 3200], ['How do I change my email address', 0],
];
const NAMES = ['Asha', 'Ravi', 'Meera', 'Dev', 'Zoya', 'Kabir', 'Nila', 'Omar'];
export function sampleEvent(n, random) {
  const pick = (a) => a[Math.floor(random() * a.length)];
  const id = `evt_${(n + 1000).toString(36)}${Math.floor(random() * 46656).toString(36).padStart(3, '0')}`;
  const r = random();
  if (r < 0.45) return { id, type: 'order.paid', data: { order: `N-${4100 + n}`, customer: pick(NAMES), amount: 300 + Math.floor(random() * 60) * 50 } };
  if (r < 0.6) return { id, type: 'payment.failed', data: { order: `N-${4100 + n}`, customer: pick(NAMES), amount: 300 + Math.floor(random() * 60) * 50 } };
  const [message, amount] = TICKETS[n % TICKETS.length];
  return { id, type: 'ticket.opened', data: { customer: pick(NAMES), message, amount } };
}
