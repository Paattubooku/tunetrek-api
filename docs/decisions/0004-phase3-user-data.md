# 0004 — Phase 3 user data and hosting choices

- **New Supabase project `tunetrek`** (ap-south-1, free). A separate project avoids mixing with other apps and keeps within the free limit of two active projects.
- **Username login via an Edge Function** (`supabase/functions/username-login`). It uses the platform-provided service key inside Supabase, so the service-role key is never stored on Vercel. The API proxies `POST /v1/auth/login` to it with the anon key. Failures always return the same generic 401.
- **User id only from the verified bearer token.** `requireUser` verifies via `auth.getUser`, then queries with a user-scoped client so RLS (`auth.uid() = user_id`) applies. No route takes a user id in the path, query or body.
- **Stored items are stripped of media fields** (`stripMedia`) before they reach the database.
- **Upstash skipped** (user's choice). L1 in-memory LRU plus CDN `s-maxage` only; `CACHE_DRIVER=memory`.
- **Production protection**: Vercel `ssoProtection` is set to preview-only so the production URL is public. Previews stay protected.
- **Keep-alive**: `.github/workflows/keepalive.yml` calls `GET /v1/health/db` daily so the free Supabase project is not paused.
- **Known nit**: `DELETE /v1/me/playlists/{id}` on a playlist you don't own returns `{ok:true}` (RLS deletes nothing). No data is exposed or changed.
- **`scripts/migrate-users.ts`** is dry-run by default and needs an export of the old DB, which this session has no access to; it has not been run against real data.
