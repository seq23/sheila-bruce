// POST /api/subscribe { name, email }: the guest-list signup on /contact. Guarded like /api/contact.
import { SUBSCRIBE_LIMITS, cleanEmail, cleanLine, guardForm, relay, reply } from '../_shared/form-guard.ts';

// GET /api/subscribe: are the settings a signup needs in place? Yes/no only, no values; reads and sends
// nothing. It does not prove delivery. Without this, GET falls through to the home page with a 200.
export function onRequestGet({ env }: any) {
  const relayConfigured = Boolean(env.GOOGLE_APPS_SCRIPT_URL);
  const capStoreBound = Boolean(env.ADMIN_LOCKOUT);
  const ready = relayConfigured && capStoreBound;
  return reply({ ok: ready, ready, relayConfigured, capStoreBound }, ready ? 200 : 503);
}

export async function onRequestPost({ request, env }: any) {
  const guarded = await guardForm(request, env, 'subscribe', SUBSCRIBE_LIMITS);
  if ('response' in guarded) return guarded.response;
  const name = cleanLine(guarded.body.name, 100);
  const email = cleanEmail(guarded.body.email);
  if (!name || !email) {
    return reply({ ok: false, error: 'INVALID_SUBSCRIBE_FIELDS', message: 'Please enter a name and valid email.' }, 400);
  }
  const sent = await relay(env, {
    name,
    email,
    source: 'contact-page-mailing-list',
    page: '/contact',
    submittedAt: new Date().toISOString(),
    userAgent: (request.headers.get('user-agent') || '').slice(0, 200)
  });
  if (!sent.ok) {
    return reply({ ok: false, error: sent.error === 'RELAY_NOT_CONFIGURED' ? 'GOOGLE_APPS_SCRIPT_URL_MISSING' : 'SHEET_APPEND_FAILED', message: 'Mailing list intake failed.' }, sent.status);
  }
  return reply({ ok: true, message: 'You’re on the list. Fabulous things are coming.' }, 200);
}
