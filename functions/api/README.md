# Cloudflare Functions

These endpoints implement the private low-friction admin publishing runtime.
They read owner-provided values from Cloudflare environment variables listed in `ENV_REGISTRY.md` and use the GitHub Contents API to create, unpublish, republish, delete, and feature content.

## Public forms (`contact.ts`, `subscribe.ts`)

Both go through `functions/_shared/form-guard.ts`: JSON only, same-origin only, 8 KB body, honeypot field `office_note`, per-IP hourly and daily caps and a site-wide daily cap (KV `ADMIN_LOCKOUT`, keys `form:*`). The recipient is fixed server-side and only name, email and message are forwarded. If KV or the relay is missing or down the form refuses (503/502); it never says "sent". Counters are read-then-write, so a burst can overshoot a cap by a few. No Turnstile yet: it needs a widget on the owner's Cloudflare account.

`GET /api/subscribe` answers 200 `"ready":true` when the relay URL and KV binding are both set, else 503. It sends nothing and does not prove delivery. Live check: `curl -fsS https://sheila-bruce.pages.dev/api/subscribe | grep -c '"ready":true'`.
