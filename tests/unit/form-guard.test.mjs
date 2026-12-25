// Form-spam sweep 23 Dec 2026: /api/contact was an open relay and /api/subscribe had nothing in front of it.
// This drives the real Pages Functions (functions/api/contact.ts and subscribe.ts) with a fake relay and an
// in-memory KV, and asserts what leaves the site, what is refused, and that outages never read as "sent".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const contact = await import('../../functions/api/contact.ts');
const subscribe = await import('../../functions/api/subscribe.ts');
const guard = await import('../../functions/_shared/form-guard.ts');
const root = path.resolve(import.meta.dirname, '../..');

const URL_RELAY = 'https://script.example.test/relay';
function memKV() {
  const m = new Map(); let puts = 0;
  return { m, get puts() { return puts; }, get: async (k) => m.get(k) ?? null, put: async (k, v) => { puts++; m.set(k, v); }, delete: async (k) => { m.delete(k); } };
}
const baseEnv = (over = {}) => ({ ADMIN_LOCKOUT: memKV(), GOOGLE_APPS_SCRIPT_URL: URL_RELAY, ...over });
const good = { name: 'Avery TEST', email: 'Avery.TEST@Example.com', message: 'TEST: a question about the next affair.' };
let sent;
const realFetch = globalThis.fetch;
function relayOk() { sent = []; globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response('ok', { status: 200 }); }; }
test.afterEach(() => { globalThis.fetch = realFetch; });

function req(path, body, { ip = '203.0.113.7', headers = {}, raw } = {}) {
  return new Request(`https://sheila-bruce.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...headers },
    body: raw ?? JSON.stringify(body)
  });
}
const callContact = (env, body, o) => contact.onRequestPost({ env, request: req('/api/contact', body, o) });
const callSub = (env, body, o) => subscribe.onRequestPost({ env, request: req('/api/subscribe', body, o) });

test('a real contact entry is delivered once, with only name, email, message and a fixed recipient', async () => {
  relayOk();
  const res = await callContact(baseEnv(), good);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, URL_RELAY);
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['email', 'message', 'name', 'source', 'submittedAt', 'to', 'userAgent']);
  assert.equal(sent[0].body.to, guard.DEFAULT_TO);
  assert.equal(sent[0].body.email, 'avery.test@example.com');
});

test('the caller can never choose the recipient or add fields: to/cc/bcc/subject/replyTo are dropped', async () => {
  relayOk();
  const evil = { ...good, to: 'victim@example.org', cc: 'v2@example.org', bcc: 'v3@example.org', subject: 'You won', replyTo: 'x@example.org', htmlBody: '<b>x</b>' };
  assert.equal((await callContact(baseEnv(), evil)).status, 200);
  const b = sent[0].body;
  assert.equal(b.to, guard.DEFAULT_TO);
  for (const k of ['cc', 'bcc', 'subject', 'replyTo', 'htmlBody']) assert.equal(k in b, false, `${k} leaked through`);
  assert.equal(JSON.stringify(b).includes('victim@example.org'), false);
});

test('the owner can set CONTACT_TO_EMAIL, but a junk value falls back to the default, never to two recipients', async () => {
  relayOk();
  await callContact(baseEnv({ CONTACT_TO_EMAIL: 'owner@example.com' }), good, { ip: '198.51.100.1' });
  assert.equal(sent[0].body.to, 'owner@example.com');
  await callContact(baseEnv({ CONTACT_TO_EMAIL: 'a@example.com, b@example.com' }), good, { ip: '198.51.100.2' });
  assert.equal(sent[1].body.to, guard.DEFAULT_TO);
});

test('header injection: line breaks, second addresses and brackets in the email are refused, nothing is sent', async () => {
  relayOk();
  const env = baseEnv();
  const bad = ['a@example.com\r\nBcc: v@example.org', 'a@example.com\nBcc: v@example.org', 'a@example.com, v@example.org', 'a@example.com;v@example.org',
    '<a@example.com>', '"a b"@example.com', 'a@example.com v@example.org', 'a@b', ['a@example.com'], { x: 1 }, 42, null];
  for (const email of bad) assert.equal((await callContact(env, { ...good, email }, { ip: `192.0.2.${bad.indexOf(email) + 1}` })).status, 400, JSON.stringify(email));
  assert.equal(sent.length, 0);
});

test('line breaks in the name are flattened to spaces so they cannot start a header line', async () => {
  relayOk();
  await callContact(baseEnv(), { ...good, name: 'Avery\r\nBcc: v@example.org' });
  assert.equal(/[\r\n]/.test(sent[0].body.name), false);
  assert.equal(sent[0].body.name, 'Avery Bcc: v@example.org');
});

test('missing, empty, oversize and non-text fields are refused (400) and nothing is sent', async () => {
  relayOk();
  const env = baseEnv();
  let n = 0;
  const ip = () => `192.0.2.${100 + ++n}`;
  for (const b of [{}, { ...good, name: '' }, { ...good, message: '   ' }, { ...good, message: 'x'.repeat(2001) }, { ...good, name: 'x'.repeat(101) }, { ...good, name: ['a'] }, { ...good, message: { a: 1 } }]) {
    assert.equal((await callContact(env, b, { ip: ip() })).status, 400);
  }
  assert.equal(sent.length, 0);
});

test('boundaries: a 2000-character message and a 100-character name are accepted', async () => {
  relayOk();
  assert.equal((await callContact(baseEnv(), { ...good, name: 'n'.repeat(100), message: 'm'.repeat(2000) })).status, 200);
});

test('not JSON, wrong content type, other origin, huge body: refused before anything is counted or sent', async () => {
  relayOk();
  const env = baseEnv();
  assert.equal((await callContact(env, good, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await callContact(env, good, { headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await callContact(env, good, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await callContact(env, null, { raw: 'x'.repeat(guard.MAX_BODY_BYTES + 1) })).status, 413);
  assert.equal((await callContact(env, null, { headers: { 'content-length': String(guard.MAX_BODY_BYTES + 1) }, raw: '{}' })).status, 413);
  assert.equal((await callContact(env, null, { raw: 'not json' })).status, 400);
  assert.equal((await callContact(env, null, { raw: '[1,2]' })).status, 400);
  assert.equal(sent.length, 0);
  assert.equal(env.ADMIN_LOCKOUT.puts, 0);
  assert.equal((await callContact(env, good, { headers: { origin: 'https://sheila-bruce.test' } })).status, 200);
});

test('per-IP hourly cap: the 4th contact from one address is 429 with retry-after, other addresses still get through', async () => {
  relayOk();
  const env = baseEnv();
  for (let i = 0; i < guard.CONTACT_LIMITS.perIpHour; i++) assert.equal((await callContact(env, good)).status, 200);
  const stopped = await callContact(env, good);
  assert.equal(stopped.status, 429);
  assert.ok(Number(stopped.headers.get('retry-after')) > 0);
  assert.equal(sent.length, guard.CONTACT_LIMITS.perIpHour);
  assert.equal((await callContact(env, good, { ip: '198.51.100.99' })).status, 200);
});

test('a forged x-forwarded-for does not buy a fresh allowance', async () => {
  relayOk();
  const env = baseEnv();
  for (let i = 0; i < guard.CONTACT_LIMITS.perIpHour; i++) await callContact(env, good, { headers: { 'x-forwarded-for': `10.0.0.${i}` } });
  assert.equal((await callContact(env, good, { headers: { 'x-forwarded-for': '10.9.9.9' } })).status, 429);
});

test('per-IP daily cap holds across hours; site-wide daily cap holds across addresses', async () => {
  const kv = memKV();
  const lim = { perIpHour: 5, perIpDay: 3, siteDay: 4 };
  const t = Date.UTC(2026, 11, 23, 1, 0, 0);
  for (let h = 0; h < 3; h++) assert.equal((await guard.takeSlot(kv, 'x', '1.1.1.1', lim, t + h * 3_600_000)).ok, true);
  assert.equal((await guard.takeSlot(kv, 'x', '1.1.1.1', lim, t + 4 * 3_600_000)).ok, false, 'per-IP day');
  assert.equal((await guard.takeSlot(kv, 'x', '2.2.2.2', lim, t + 5 * 3_600_000)).ok, true);
  assert.equal((await guard.takeSlot(kv, 'x', '3.3.3.3', lim, t + 5 * 3_600_000)).ok, false, 'site day');
  assert.equal((await guard.takeSlot(kv, 'x', '1.1.1.1', lim, t + 24 * 3_600_000)).ok, true, 'next day opens again');
});

test('a refused flood writes nothing to KV', async () => {
  relayOk();
  const env = baseEnv();
  for (let i = 0; i < guard.CONTACT_LIMITS.perIpHour; i++) await callContact(env, good);
  const before = env.ADMIN_LOCKOUT.puts;
  for (let i = 0; i < 20; i++) assert.equal((await callContact(env, good)).status, 429);
  assert.equal(env.ADMIN_LOCKOUT.puts, before);
});

test('outage: KV binding missing, KV throwing, or a corrupt counter all refuse (503) and send nothing', async () => {
  relayOk();
  const noKv = baseEnv(); delete noKv.ADMIN_LOCKOUT;
  assert.equal((await callContact(noKv, good)).status, 503);
  assert.equal((await callSub(noKv, good)).status, 503);
  const broken = baseEnv({ ADMIN_LOCKOUT: { get: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); } } });
  assert.equal((await callContact(broken, good)).status, 503);
  const corrupt = baseEnv(); corrupt.ADMIN_LOCKOUT.m.set(`form:contact:site-d:${Math.floor(Date.now() / 86_400_000)}`, 'abc');
  assert.equal((await callContact(corrupt, good)).status, 503);
  const putFails = baseEnv({ ADMIN_LOCKOUT: { get: async () => null, put: async () => { throw new Error('quota'); } } });
  assert.equal((await callSub(putFails, good)).status, 503);
  assert.equal(sent.length, 0);
});

test('outage: relay URL unset, refusing, or unreachable is never reported as sent', async () => {
  const none = await callContact(baseEnv({ GOOGLE_APPS_SCRIPT_URL: undefined }), good);
  assert.equal(none.status, 503);
  assert.notEqual((await none.json()).ok, true);
  globalThis.fetch = async () => new Response('Exception: secret detail from script', { status: 500 });
  const refused = await callContact(baseEnv(), good, { ip: '198.51.100.20' });
  assert.equal(refused.status, 502);
  const refusedText = await refused.text();
  assert.equal(refusedText.includes('secret detail'), false);
  assert.equal(JSON.parse(refusedText).ok, false);
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 10.0.0.1:443'); };
  const down = await callSub(baseEnv(), good, { ip: '198.51.100.21' });
  assert.equal(down.status, 502);
  const downText = await down.text();
  assert.equal(downText.includes('ECONNREFUSED'), false);
  assert.equal(JSON.parse(downText).ok, false);
});

test('honeypot: a filled hidden field gets a fake 200 and nothing is sent; an empty one is a real entry', async () => {
  relayOk();
  const env = baseEnv();
  const fake = await callContact(env, { ...good, [guard.HONEYPOT]: 'http://spam.example' });
  assert.equal(fake.status, 200);
  assert.equal(sent.length, 0);
  assert.equal((await callSub(env, { ...good, [guard.HONEYPOT]: 'x' })).status, 200);
  assert.equal(sent.length, 0);
  assert.equal((await callSub(env, { ...good, [guard.HONEYPOT]: '' })).status, 200);
  assert.equal(sent.length, 1);
});

test('subscribe: a real signup is delivered with name and lower-cased email only; bad ones are refused', async () => {
  relayOk();
  const env = baseEnv();
  const res = await callSub(env, { name: 'Avery TEST', email: 'Avery@Example.com', to: 'v@example.org', cc: 'x@example.org' });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['email', 'name', 'page', 'source', 'submittedAt', 'userAgent']);
  assert.equal(sent[0].body.email, 'avery@example.com');
  assert.equal((await callSub(env, { name: 'A', email: 'a@example.com\r\nBcc: v@example.org' }, { ip: '192.0.2.50' })).status, 400);
  assert.equal(sent.length, 1);
});

test('subscribe is capped per IP and for the whole site', async () => {
  relayOk();
  const env = baseEnv();
  for (let i = 0; i < guard.SUBSCRIBE_LIMITS.perIpHour; i++) assert.equal((await callSub(env, good)).status, 200);
  assert.equal((await callSub(env, good)).status, 429);
  const small = baseEnv();
  const site = guard.SUBSCRIBE_LIMITS.siteDay;
  small.ADMIN_LOCKOUT.m.set(`form:subscribe:site-d:${Math.floor(Date.now() / 86_400_000)}`, String(site));
  assert.equal((await callSub(small, good, { ip: '198.51.100.77' })).status, 429);
});

test('the public form on /contact carries the honeypot the guard looks for', () => {
  const page = fs.readFileSync(path.join(root, 'src/pages/contact.astro'), 'utf8');
  const form = page.slice(page.indexOf('data-email-list-form'), page.indexOf('</form>', page.indexOf('data-email-list-form')));
  assert.ok(form.includes(`name="${guard.HONEYPOT}"`), 'contact form lost its honeypot input');
  assert.match(form, /tabindex="-1"/);
  assert.match(form, /aria-hidden="true"/);
  assert.match(fs.readFileSync(path.join(root, 'src/scripts/site.js'), 'utf8'), /Object\.fromEntries\(new FormData\(form\)\)/, 'signup script must send every form field, honeypot included');
});

// PR 12 engineering check: seeing the hidden input on /contact passed even with every signup answering 503.
test('GET /api/subscribe says whether a signup is set up: yes/no only, nothing read, sent or written', async () => {
  relayOk();
  const env = baseEnv();
  const ok = await subscribe.onRequestGet({ env });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ok.json(), { ok: true, ready: true, relayConfigured: true, capStoreBound: true });
  for (const [over, relayConfigured, capStoreBound] of [[{ GOOGLE_APPS_SCRIPT_URL: undefined }, false, true], [{ ADMIN_LOCKOUT: undefined }, true, false]]) {
    const res = await subscribe.onRequestGet({ env: baseEnv(over) });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { ok: false, ready: false, relayConfigured, capStoreBound });
  }
  assert.equal(sent.length, 0);
  assert.equal(env.ADMIN_LOCKOUT.m.size, 0);
});
