# 0005 — Old-endpoint parity and speed

- **Parity:** every old route has a v2 replacement (`docs/endpoint-map.md`) except `/mediaURL` (PRD §3).
- **Related rows** replace `/otherDetails`, which relayed any client-supplied `__call` (open proxy) and made
  the client fire one request per module. The server derives each module's call and params from the
  normalised detail, runs them in parallel (p-limit 4), caches each for 6 h, drops a failing module, and
  starts the work with `waitUntil` while the detail page is being served.
- **CDN windows:** public responses send `stale-while-revalidate=86400, stale-if-error=86400`, so after the
  first request the edge answers instantly and refreshes in the background.
- **Home location:** the frontend calls `/v1/geo` once per browser session and then the CDN-cacheable
  `/v1/home?city=&state=` (header-located responses are `private`).
- **Auth:** register / forgot / refresh / logout / password go through the API with the anon key; the
  frontend no longer bundles supabase-js. A trigger (`private.handle_new_user`) creates the profile at
  sign-up; `public.username_available` is SECURITY DEFINER on purpose (returns only a boolean), which the
  Supabase advisor flags as a warning.
- **Not done:** scheduled cache warming (GitHub Actions minutes on a private repo would exceed the free
  quota at a useful frequency; Vercel Hobby cron is daily only).
