// Public form guard (form-spam sweep, 23 Dec 2026). /api/contact was an open relay: anyone could post any
// text and any extra field to the owner's Apps Script, with nothing in front of it. Every public form here
// (/api/contact, /api/subscribe) now goes through guardForm() before anything is sent anywhere.
// Refuses, in order: wrong method/type (415), a different origin (403), a big body (413), a missing
// cap store (503), too many from one address or from the whole site (429), junk fields (400).
// A filled honeypot gets a fake 200 and nothing is sent. Caps live in the existing KV binding
// (ADMIN_LOCKOUT, keys prefixed "form:"); if KV is missing or errors the form is refused (503), never open.
// Self-contained (no relative imports) so tests/unit/form-guard.test.mjs can import it directly.

type KV = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
};
export type FormEnv = { ADMIN_LOCKOUT?: KV; GOOGLE_APPS_SCRIPT_URL?: string; CONTACT_TO_EMAIL?: string };

export const MAX_BODY_BYTES = 8 * 1024;
export const DEFAULT_TO = 'asheilabruceaffair@gmail.com';
export const HONEYPOT = 'office_note';
export const RELAY_TIMEOUT_MS = 8000;

export type Limits = { perIpHour: number; perIpDay: number; siteDay: number };
export const CONTACT_LIMITS: Limits = { perIpHour: 3, perIpDay: 8, siteDay: 40 };
export const SUBSCRIBE_LIMITS: Limits = { perIpHour: 5, perIpDay: 15, siteDay: 300 };

export function reply(data: unknown, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}
const refuse = (status: number, error: string, message: string, headers: Record<string, string> = {}) => reply({ ok: false, error, message }, status, headers);

function clientIp(request: Request) {
  // Only the header Cloudflare sets itself: x-forwarded-for is the caller's to forge.
  return (request.headers.get('cf-connecting-ip') || 'unknown').slice(0, 64);
}

// One address only: no spaces, commas, angle brackets, quotes or line breaks, so it can never become a
// second recipient or a new header line.
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export function cleanEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return v.length <= 254 && EMAIL_RE.test(v) ? v : null;
}

// Text for a name or subject line: no control characters (CR/LF would start a new header line).
export function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length >= 1 && v.length <= max ? v : null;
}

export function cleanMessage(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return v.length >= 1 && v.length <= max ? v : null;
}

// The recipient is fixed by the server: the owner's env value if it is one clean address, else the default.
export function recipient(env: FormEnv) {
  return cleanEmail(env.CONTACT_TO_EMAIL) || DEFAULT_TO;
}

async function readCount(kv: KV, key: string) {
  const raw = await kv.get(key);
  const n = raw === null ? 0 : Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error('bad counter');
  return n;
}

// Checks all three counters first and writes none when one is over, so a flood costs reads, not writes.
export async function takeSlot(kv: KV, form: string, ip: string, limits: Limits, nowMs = Date.now()) {
  const hour = Math.floor(nowMs / 3_600_000);
  const day = Math.floor(nowMs / 86_400_000);
  const keys = [
    { key: `form:${form}:ip-h:${ip}:${hour}`, max: limits.perIpHour, ttl: 3600 + 60 },
    { key: `form:${form}:ip-d:${ip}:${day}`, max: limits.perIpDay, ttl: 86_400 + 60 },
    { key: `form:${form}:site-d:${day}`, max: limits.siteDay, ttl: 86_400 + 60 }
  ];
  const counts = await Promise.all(keys.map((k) => readCount(kv, k.key)));
  const over = keys.findIndex((k, i) => counts[i] >= k.max);
  if (over !== -1) {
    const hourLeft = 3600 - Math.floor((nowMs % 3_600_000) / 1000);
    const dayLeft = 86_400 - Math.floor((nowMs % 86_400_000) / 1000);
    return { ok: false as const, retryAfter: over === 0 ? hourLeft : dayLeft };
  }
  await Promise.all(keys.map((k, i) => kv.put(k.key, String(counts[i] + 1), { expirationTtl: k.ttl })));
  return { ok: true as const };
}

export type Guarded = { response: Response } | { body: Record<string, unknown> };

export async function guardForm(request: Request, env: FormEnv, form: string, limits: Limits): Promise<Guarded> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) {
    return { response: refuse(415, 'JSON_ONLY', 'Please use the form on the site.') };
  }
  const origin = request.headers.get('origin');
  if (origin) {
    let same = false;
    try { same = new URL(origin).host === new URL(request.url).host; } catch { same = false; }
    if (!same) return { response: refuse(403, 'WRONG_ORIGIN', 'This form only works from the site.') };
  }
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return { response: refuse(413, 'TOO_LARGE', 'That message is too long.') };
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return { response: refuse(413, 'TOO_LARGE', 'That message is too long.') };
  let body: unknown;
  try { body = JSON.parse(raw); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { response: refuse(400, 'BAD_REQUEST', 'Please fill in the form and try again.') };
  }
  if (!env.ADMIN_LOCKOUT) return { response: refuse(503, 'FORM_NOT_CONFIGURED', 'This form is not set up on this site yet.') };
  try {
    const slot = await takeSlot(env.ADMIN_LOCKOUT, form, clientIp(request), limits);
    if (!slot.ok) {
      return { response: refuse(429, 'TOO_MANY', 'Too many tries. Please wait a while, or email us directly.', { 'retry-after': String(slot.retryAfter) }) };
    }
  } catch {
    return { response: refuse(503, 'FORM_UNAVAILABLE', 'This form is not available right now. Please email us directly.') };
  }
  const fields = body as Record<string, unknown>;
  const trap = fields[HONEYPOT];
  if (trap !== undefined && trap !== null && String(trap).trim() !== '') {
    // A bot filled the hidden field. Look successful, send nothing.
    return { response: reply({ ok: true, message: 'Thank you.' }, 200) };
  }
  return { body: fields };
}

// Sends one object to the owner's Apps Script. Any failure is "not delivered", never "sent".
export async function relay(env: FormEnv, payload: Record<string, unknown>) {
  if (!env.GOOGLE_APPS_SCRIPT_URL) return { ok: false as const, status: 503, error: 'RELAY_NOT_CONFIGURED' };
  try {
    const res = await fetch(env.GOOGLE_APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS)
    });
    return res.ok ? { ok: true as const } : { ok: false as const, status: 502, error: 'RELAY_REFUSED' };
  } catch {
    return { ok: false as const, status: 502, error: 'RELAY_UNREACHABLE' };
  }
}
