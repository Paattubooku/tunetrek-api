# 0007 — Audit hardening (free-tier only)

- **`/docs` stays public.** It documents a public API; it has no secrets and no "try it" credentials. It gets a relaxed CSP so the reference UI loads; every other route gets `default-src 'none'`.
- **Token check cache (5 min).** Verified access tokens are cached briefly to save a Supabase round trip per request. A signed-out token can keep working for up to 5 minutes; accepted for a music app.
- **`/v1/auth/username-available` is public by design** (the sign-up form needs it). It is rate-limited to 30/min per IP so it can't be used to enumerate usernames quickly.
- **Login protection is two-layered:** 5 attempts/min per IP in the API, plus 10 failures per account in 15 min in the `username-login` edge function. Trade-off: someone can lock an account for 15 minutes on purpose; the user can still reset their password.
- **Breached passwords** are refused at sign-up and password change via HIBP's k-anonymity range API (only 5 hash characters leave the server). It fails open, so an HIBP outage never blocks sign-up.
- **No separate preview database:** the free plan allows two active projects and both are used. CI rebuilds the schema from migrations in a throwaway local stack instead.
- **Uptime and backups run on GitHub Actions** (free for public repos) instead of paid monitors or Supabase PITR.
