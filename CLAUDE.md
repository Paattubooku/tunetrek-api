# tunetrek-api

Hono + TypeScript API on Vercel (region bom1) returning normalised JioSaavn catalog data,
with home feeds personalised by city. Full spec: docs/PRD.md. Read it before changing behaviour.

## Commands
- pnpm dev            # local (geo headers absent → use ?city=&state=)
- pnpm test           # unit + contract (MSW fixtures, no network)
- pnpm test:smoke     # live, needs SMOKE_BASE_URL
- pnpm fixtures:record
- pnpm lint / pnpm format (Biome)
- pnpm typecheck

## Hard rules
- Only src/saavn/ may build JioSaavn URLs, cookies, or read raw JioSaavn shapes.
- __call values come only from src/saavn/endpoints.ts (allowlist). No generic proxy route.
- Public catalog responses NEVER carry media/stream fields: strip encrypted_media_url,
  media_preview_url, vlink, rights and any *_media_* field in normalisers. No song.generateAuthToken.
  No lyrics. The ONE exception is the signed-in `GET /v1/me/stream` (owner decision,
  docs/decisions/0006-playback.md): keep it private, auth-only, saavncdn-only, no downloads/proxying.
- geo cookie IP = the server's egress IP as JioSaavn sees it (src/saavn/egress.ts). Never the
  client IP, never dots→colons.
- Never return client or egress IPs in responses or logs at info level.
- A user-selected lang always overrides location defaults.
- User routes take user id from the Supabase token only; RLS on every table.
- Every route: Zod-validated input + output schema, problem+json errors.
- Header-located /v1/home must send Cache-Control: private, no-store.

## Cost
- Zero-cost rule (PRD §3.1): everything must stay on free tiers. Never enable, choose or suggest
  anything that bills (Vercel Pro/Static IPs, Supabase Pro, paid Upstash, paid VPS, domains).
- Keep Upstash usage inside 500K commands/month: L1 memory and CDN caching come first.

## Workflow
- Work phase by phase (PRD §14). Phase 0 result decides the egress strategy.
- PRD §8.3 is the feature checklist: every capability of the old backend (except /mediaURL)
  must exist in v2. github.com/Paattubooku/tunetrek-backend is a reference for WHAT it does,
  never for HOW: don't port its code, routes, response shapes or JioSaavn call choices.
  Pick the fastest, cleanest approach per feature and record notable choices in docs/decisions/.
- New JioSaavn call → record a fixture first, then write the normaliser + contract test.
- Keep deps small (cold start). Ask before adding a dependency over ~50 kB.
