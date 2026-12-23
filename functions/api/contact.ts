// POST /api/contact { name, email, message }  (no page calls it today; kept, now guarded.)
// Recipient is fixed server-side (CONTACT_TO_EMAIL or the default), never taken from the request.
// Only name, email and message are read; every other field the caller sends is dropped.
import { CONTACT_LIMITS, cleanEmail, cleanLine, cleanMessage, guardForm, recipient, relay, reply } from '../_shared/form-guard.ts';

export async function onRequestPost({ request, env }: any) {
  const guarded = await guardForm(request, env, 'contact', CONTACT_LIMITS);
  if ('response' in guarded) return guarded.response;
  const name = cleanLine(guarded.body.name, 100);
  const email = cleanEmail(guarded.body.email);
  const message = cleanMessage(guarded.body.message, 2000);
  if (!name || !email || !message) {
    return reply({ ok: false, error: 'MISSING_REQUIRED_FIELDS', message: 'Please give your name, a valid email and a message.' }, 400);
  }
  const sent = await relay(env, {
    name,
    email,
    message,
    to: recipient(env),
    source: 'contact-form',
    submittedAt: new Date().toISOString(),
    userAgent: (request.headers.get('user-agent') || '').slice(0, 200)
  });
  if (!sent.ok) return reply({ ok: false, error: sent.error, message: 'Your message could not be sent. Please email us directly.' }, sent.status);
  return reply({ ok: true, message: 'Message sent.' }, 200);
}
