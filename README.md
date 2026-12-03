# TuneTrek API v2

City-personalised music discovery API on Hono, deployed on Vercel (region `bom1`). Free tiers only (see `docs/PRD.md` §3.1).

- Docs: `/docs` (Scalar), spec at `/openapi.json`
- Personalisation: `GET /v1/home?city=Mumbai` (or send the geo headers); the server verifies the returned section title names the requested city.
- No media or stream URLs are returned anywhere.

```bash
pnpm install
pnpm dev          # local server
pnpm test         # unit + contract tests (mocked JioSaavn)
pnpm test:smoke   # live checks, needs SMOKE_BASE_URL
```

Env: see `src/env.ts`. Decisions: `docs/decisions/`.
