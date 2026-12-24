// Webhook signatures: HMAC-SHA256 over "<timestamp>.<body>", like most payment providers use.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const key = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);

export async function sign(secret, body, seconds) {
  return `t=${seconds},v1=${hex(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(`${seconds}.${body}`)))}`;
}

export async function verify(secret, body, header, nowMs, toleranceSeconds = 300) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.trim().split('=')));
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(t)) return 'The signature is missing';
  if (Math.abs(nowMs / 1000 - t) > toleranceSeconds) return 'The signature is too old';
  const want = (await sign(secret, body, t)).split('v1=')[1];
  // Compare every character, so timing does not reveal how much was right.
  let diff = want.length ^ parts.v1.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (parts.v1.charCodeAt(i) || 0);
  return diff ? 'The signature does not match' : null;
}
