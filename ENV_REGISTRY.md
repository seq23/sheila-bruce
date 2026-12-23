# Environment Registry

| Name | Required | Where used | Notes |
|---|---:|---|---|
| ADMIN_PASSWORD | yes | `/admin` sign-in | Cloudflare Pages secret only; unset = admin returns 503 |
| ADMIN_SESSION_SECRET | yes | signs the admin session cookie | Cloudflare Pages secret (random, 32+ bytes) |
| ADMIN_LOCKOUT | yes | KV binding: per-IP lockout, 10 wrong tries / 15 min | Pages KV binding |
| GITHUB_CONTENT_TOKEN | yes for production admin publish | Cloudflare Function | GitHub token with repo content write access |
| GITHUB_REPO_OWNER | yes | Cloudflare Function | GitHub username or org |
| GITHUB_REPO_NAME | yes | Cloudflare Function | `sheila-bruce` |
| GITHUB_TARGET_BRANCH | yes | Cloudflare Function | `main` |
| CONTACT_TO_EMAIL | optional | Contact function | Fixed recipient of /api/contact (one address; the request can never choose it). Default `asheilabruceaffair@gmail.com` |
| GOOGLE_APPS_SCRIPT_URL | yes for the mailing list and contact form | Contact and subscribe functions | Apps Script relay. Unset means both forms refuse (503), never "sent" |
| ADMIN_LOCKOUT (KV binding) | yes | Admin sign-in, contact and subscribe | Also holds the form caps (keys start `form:`). Missing means the forms refuse (503) |
