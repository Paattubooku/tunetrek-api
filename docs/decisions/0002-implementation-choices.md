# 0002: Implementation choices (Phases 1-2)

- **TypeScript pinned to 5.9.** TS 7 stopped auto-resolving `@types/node` and the Vercel build failed with TS2688.
- **Egress IP source:** `Set-Cookie: geo` from a cookie-less launch call, ipify as fallback (0001).
- **Response validation:** routes declare Zod output schemas in OpenAPI; contract tests parse every response against them. Not re-parsed at runtime (cost on large feeds).
- **Rate limiting:** in-memory sliding window per instance (free, no Redis commands). Upstash is kept for the cache only.
- **Radio / suggestions:** `webradio.getSong` returns "No new song found" and `reco.getreco` returns `[]` from non-India IPs. See `0003-radio.md` for what was verified on `bom1`.
- **Song suggestions** use `reco.getreco` first (cheap, no station), station radio second.
- **Artist more-songs/albums:** JioSaavn pages are 0-based; API pages are 1-based (`page-1`). Shape is `{ songs|albums, total, last_page }`.
- **Playlists/albums:** one upstream call per request, never loop pages server-side.
- **Fixtures:** recorded with `pnpm fixtures:record`; media values are redacted to `REDACTED` (keys kept so the strip tests stay meaningful).
- **Related sections on `/v1/songs/:id`:** opt-in via `?related=true` (adds the "You Might Like" section) to keep the default call to one upstream request.
- **Not implemented, by design:** prefetch of top playlists on home (measure first), per-prefix autocomplete prefetch (frontend debounce + 10 min cache already covers it).
