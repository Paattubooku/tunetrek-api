# Runbook

Targets for a one-person, free-tier service: **RPO 24 h** (nightly backup) and **RTO 2 h**.

## Where to look first
| Signal | Where |
|---|---|
| API down / slow | GitHub → Actions → `uptime` (every 15 min) and `smoke` (every 6 h) |
| Errors | Vercel → tunetrek-api → Logs (filter `level:error`; every line has a `requestId`) |
| Database | Supabase → project `tunetrek` → Logs / Reports |

## Bad deploy
1. Vercel → tunetrek-api (or tunetrek-frontend) → Deployments → last good one → **Instant Rollback**. Takes seconds, no rebuild.
2. Revert the commit on `main` so the next deploy doesn't bring it back.

## Supabase project paused
The free plan pauses a project after a week without traffic; `keepalive.yml` pings daily to prevent it.
If it happens: Supabase dashboard → project → **Restore project** (a few minutes). `/v1/health/db` turns green when it's back.

## JioSaavn down or changed
Catalogue endpoints return 502 with a friendly message; user data (likes, playlists) still works.
Check `pnpm test:smoke`. If a field moved, re-record fixtures (`pnpm fixtures:record`), fix the mapper in `src/services`, ship.

## Restore from backup
Backups are the `db-backup` artifacts of the `backup` workflow (30 days), encrypted with `BACKUP_PASSPHRASE`.
1. Download the artifact, then decrypt:
   `gpg --decrypt tunetrek-YYYY-MM-DD.tgz.gpg > backup.tgz && tar -xzf backup.tgz`
2. Into the existing project (or a fresh one):
   `psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f dump/roles.sql -f dump/schema.sql -c 'SET session_replication_role = replica' -f dump/data.sql`
3. If it's a new project: update `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` in Vercel, redeploy the `username-login` edge function, and redeploy the API.
4. Check `/v1/health/db`, sign in, open Library.

Test a restore into a local stack (`supabase db start`) once a quarter so the steps stay true.

## Leaked key
Supabase → Settings → API → roll the key → update Vercel env → redeploy. Same for Upstash.
