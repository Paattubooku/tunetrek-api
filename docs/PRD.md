# PRD: TuneTrek API v2

A new, fast backend for TuneTrek that returns JioSaavn catalog data, with home feeds personalised by the user's city: a user in Mumbai, Hyderabad or Chennai gets their own "What's Hot In <city>" section.

- **Owner:** PTR
- **Status:** ready to build
- **Replaces:** `Paattubooku/tunetrek-backend` (Express, live at `tunetrek-backend.vercel.app`)
- **Suggested new repo:** `Paattubooku/tunetrek-api`
- **Build tool:** Claude Code. Section 15 is a ready-made `CLAUDE.md`.

---

## 1. Background: what we know (verified 3 Dec 2026)

These findings come from live tests in a real browser on jiosaavn.com, from reading the TuneTrek backend, and from about 20 public GitHub wrappers.

### 1.1 How JioSaavn personalises by city

1. The home feed comes from one call: `GET https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData&api_version=4&_format=json&_marker=0&ctx=web6dot0`.
2. The city section is the module with key **`city_mod`**:
   - `modules.city_mod.title` is `"What's Hot In Chennai"`
   - `modules.city_mod.subtitle` is `"Trending This Week"`
   - `city_mod[]` holds 24 items, mixing `song`, `playlist` and `artist`
3. JioSaavn decides the city from a **`geo` cookie**: `geo=<IP>,<CC>,<State>,<City>,<PIN>` (values URL-encoded, commas as `%2C`). There is also `mm_latlong=<lat>,<lon>`.
4. **With no `geo` cookie, JioSaavn looks up the caller's IP.** Tested: no cookies at all still gave "What's Hot In Chennai" from a Chennai connection.
5. **JioSaavn only trusts the cookie when its IP matches the caller's IP.** Tested from one browser:

   | `geo` cookie sent | `city_mod` title |
   |---|---|
   | real caller IP + Mumbai | **What's Hot In Mumbai** (cookie trusted) |
   | someone else's IP + Mumbai | What's Hot In Chennai (cookie ignored, caller's IP used) |
   | none | What's Hot In Chennai |

6. Language comes from the `L` cookie (e.g. `L=tamil%2Cenglish`), independent of city.

### 1.2 Why the current TuneTrek backend shows "What's Hot In Ashburn"

`tunetrek-backend` looks up the **user's** IP (ip-api.com) and writes it into the cookie. JioSaavn sees the request coming from **Vercel's** IP, so the IPs never match. JioSaavn ignores the cookie and looks up Vercel's IP. The default Vercel function region is `iad1` (Washington, D.C.), so every user gets "Ashburn". `formatLocationForCookie` also turns `49.206.118.191` into `49:206:118:191`, which can never match anything.

### 1.3 What other public repos do

Every public wrapper checked hardcodes one city (mostly Mumbai, with coordinates in the IP slot), pastes the developer's own browser cookie, or sends junk such as `geo=in`. None build the cookie per user correctly. Apps that call JioSaavn directly **from the phone** (BlackHole and its forks) get the right city for free, because the phone's own IP is used. A browser frontend can't do that because of CORS, hence this backend.

Reference for structure and code quality: `sumitkolhe/jiosaavn-api` (Hono, Zod OpenAPI, Vitest, deploys to Vercel `bom1` or Cloudflare Workers).

### 1.4 Platform facts this design relies on

- Vercel adds the visitor's location to every function request: `x-vercel-ip-country`, `x-vercel-ip-country-region` (ISO 3166-2 code, e.g. `TN`), `x-vercel-ip-city` (non-ASCII characters URL-encoded) and `x-vercel-ip-postal-code`. They are **not set when running locally**.
- Vercel functions **do not have a fixed outgoing IP**. Pinning a region does not make it stable. Static IPs are Pro/Enterprise only and cost $100/month per project.
- Hono deploys to Vercel with zero config; set `"regions": ["bom1"]` (Mumbai) in `vercel.json`.
- Vercel Runtime Cache (`getCache` from `@vercel/functions`) is a per-region key/value cache with TTL and tags. Fallback if unavailable: Upstash Redis (free tier: 500K commands/month, 256 MB).

---

## 2. Goals

| # | Goal | Measure |
|---|---|---|
| G1 | Users in different cities get their own city section | Preview deploy: `/v1/home?city=Mumbai`, `Hyderabad` and `Chennai` each return a `city.title` naming that city |
| G2 | Fast | p95 **< 150 ms** on cache hit, **< 1.8 s** on miss (JioSaavn's launch call alone takes about 1.4 s) |
| G3 | Clean, typed, stable responses | Every endpoint validated by a Zod schema; OpenAPI docs at `/docs` |
| G4 | Resilient to JioSaavn hiccups | Timeouts, one retry, stale-while-error from cache; no 500 when cached data exists |
| G5 | Safe | No open proxy, no IP in responses, CORS allowlist, user data behind auth + Row Level Security |

## 3. Non-goals and hard limits

- **No audio playback or download URLs.** The current backend decrypts JioSaavn's `encrypted_media_url` (`src/utils/crypto.js`, `/mediaURL/:id/:urlid`). That gets around JioSaavn's protection on licensed music, so v2 must **not** include it: no decryption, no `song.generateAuthToken` calls, and no passing `encrypted_media_url` or other media fields through to clients. Each item has a `permaUrl` to JioSaavn for "Listen on JioSaavn". **This means TuneTrek cannot play full songs from this backend;** a legal audio source is a separate decision.
- **No lyrics.**
- No scraping JioSaavn web pages; JSON `api.php` calls only.
- No Express. No ip-api.com.

### 3.1 Zero-cost rule (hard requirement)

The whole project must run at **₹0 / $0 per month**. Never choose, enable or suggest anything that bills, including trials that convert to paid. If a feature needs a paid tier, use the free alternative below or leave it out and note it in `docs/decisions/`.

| Need | Free choice | Free-tier limits to design around |
|---|---|---|
| Hosting | **Vercel Hobby**, region `bom1` | Personal, non-commercial use only. 1M function invocations/month. Going over doesn't bill; the account can be paused until the 30-day window resets. Runtime logs kept 1 hour |
| Shared cache (L2) | **Upstash Redis free** (default) | 500K commands/month, 256 MB. Budget: about 1 GET per request plus 1 SET per miss. Rely on L1 memory and CDN `s-maxage` first so Redis is the third layer, not the first |
| Vercel Runtime Cache | Use **only if it works on Hobby at no cost** (check in Phase 0); otherwise skip | |
| Auth + DB | **Supabase Free** | 2 active projects, 500 MB DB. **Pauses after 1 week of inactivity** → add a free keep-alive: a GitHub Actions scheduled workflow (daily) that calls `GET /v1/health/db`, which runs one cheap query |
| Rate limiting | Upstash Ratelimit on the same free Redis (sliding window), or in-memory per instance if the command budget is tight | Counts against the 500K commands |
| Fixed outgoing IP (only if Phase 0 needs it) | **Oracle Cloud Always Free** VM in the Mumbai (`ap-mumbai-1`) home region, running the same Hono app with `@hono/node-server` + Caddy (free TLS) | One public IP, about 50 Mbps. Ampere capacity in Mumbai is often unavailable; the small AMD shape (1/8 OCPU, 1 GB RAM) is enough for this API. Sign-up asks for a card to verify; PTR must do the sign-up himself |
| Monitoring | Vercel's built-in logs + a free GitHub Actions smoke test every 6 hours that checks `/health` and the Chennai/Mumbai city match | |
| Domain | `*.vercel.app` (free); no custom domain | |
| CI | GitHub Actions (free for this usage) | |

Explicitly **banned** because they cost money: Vercel Pro, Vercel Static IPs, Supabase Pro, paid Upstash plans, paid VPS providers, custom domains.

**Risk to accept up front:** this whole service depends on JioSaavn's **private, undocumented** API. It goes against their terms, can break without notice, and the geo-cookie behaviour in §1.1 could change any day. Keep the JioSaavn code isolated (§6) so a break is a one-folder fix.

---

## 4. Users and main flows

- **Listener (anonymous):** opens TuneTrek, sees a home feed for their city and languages, searches, and browses albums, playlists and artists.
- **Listener (signed in):** also has favourites, recently played and their own playlists.
- **PTR (operator):** checks `/health` and logs, and sees city-match rates.

Main flow: Home load
1. Frontend calls `GET /v1/home` (optionally `?lang=tamil,english`).
2. API works out the location: query override, then Vercel headers, then a default of Chennai, TN.
3. API checks the cache key `home:v2:{cityKey}:{langKey}`. On a hit it returns immediately.
4. On a miss: get the server's outgoing IP, build the `geo` cookie, call `webapi.getLaunchData` and `content.getTopSearches` in parallel, normalise, verify the city, and cache.
5. Response includes `location: { city, state, matched }`.

---

## 5. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node.js 22 on Vercel Functions (Fluid compute), region `bom1` | Closest to JioSaavn and Indian users; warm instances keep in-memory caches |
| Framework | **Hono** + `@hono/zod-openapi` | Fast and tiny; typed routes; OpenAPI for free; same pattern as `sumitkolhe/jiosaavn-api` |
| Validation | Zod | Request params and normalised response shapes |
| HTTP client | native `fetch` with `AbortSignal.timeout` | No dependency |
| Cache L1 | In-memory LRU (`lru-cache`) per instance | Sub-millisecond; survives between requests on a warm instance |
| Cache L2 | Upstash Redis free tier (default); Vercel Runtime Cache only if free on Hobby | Shared across instances; same `cache/` interface for both. Watch the 500K commands/month budget (§3.1) |
| CDN | `Cache-Control: s-maxage` on URL-keyed public endpoints | Free edge caching |
| Auth + DB (Phase 3) | Supabase (Auth + Postgres + RLS) | Already used by TuneTrek; replaces the hand-rolled JWT/bcrypt |
| Docs | Scalar at `/docs`, OpenAPI JSON at `/openapi.json` | |
| Tests | Vitest + MSW (recorded JioSaavn fixtures) | Fast unit/contract tests without hitting JioSaavn |
| Lint/format | Biome | One tool, fast |
| Package manager | pnpm | |

---

## 6. Architecture

```
Client ──> Vercel CDN ──> Hono app (bom1)
                            │
              ┌─────────────┼──────────────────────────┐
              │  middleware: requestId, timing, CORS,   │
              │  geo context, error handler             │
              ├─────────────────────────────────────────┤
              │  routes/   (thin: parse → service → 200)│
              │  services/ (home, search, album, …)     │
              │  cache/    (L1 LRU → L2 runtime cache)  │
              ├─────────────────────────────────────────┤
              │  saavn/   ← ONLY folder that knows      │
              │   client.ts   endpoints.ts  cookies.ts  │
              │   egress.ts   normalize/*.ts            │
              └─────────────────┬───────────────────────┘
                                ▼
                      www.jiosaavn.com/api.php
```

Rule: nothing outside `src/saavn/` builds JioSaavn URLs, cookies or raw shapes. Routes and services only see normalised types.

### 6.1 Folder structure

```
tunetrek-api/
├─ src/
│  ├─ index.ts              # export default app (Vercel entry)
│  ├─ app.ts                # Hono app, middleware, route mounting, /docs
│  ├─ env.ts                # Zod-validated env
│  ├─ middleware/
│  │  ├─ geo.ts             # builds GeoContext from query/headers
│  │  ├─ errors.ts          # problem+json error handler
│  │  └─ cors.ts
│  ├─ geo/
│  │  ├─ regions-in.ts      # ISO 3166-2:IN code → state name
│  │  ├─ languages.ts       # state → default languages
│  │  └─ context.ts         # GeoContext type + resolve()
│  ├─ saavn/
│  │  ├─ client.ts          # saavnFetch(call, params, {geo, lang})
│  │  ├─ endpoints.ts       # allowlist of __call names
│  │  ├─ cookies.ts         # buildCookie(egressIp, geo, lang)
│  │  ├─ egress.ts          # getEgressIp() with cache + refresh
│  │  └─ normalize/         # song.ts album.ts playlist.ts artist.ts home.ts search.ts common.ts
│  ├─ cache/
│  │  ├─ index.ts           # cached(key, ttl, fn, {swr, tags})
│  │  ├─ memory.ts
│  │  └─ runtime.ts         # @vercel/functions getCache adapter (+ upstash.ts fallback)
│  ├─ services/             # home.ts search.ts songs.ts albums.ts playlists.ts artists.ts charts.ts radio.ts
│  ├─ routes/               # one file per resource, OpenAPI route definitions
│  ├─ schemas/              # Zod response schemas (shared types)
│  └─ user/                 # Phase 3: favorites, recents, playlists (Supabase)
├─ test/
│  ├─ fixtures/saavn/       # recorded JSON responses
│  ├─ unit/  contract/  smoke/
├─ scripts/
│  ├─ record-fixtures.ts    # refresh fixtures from JioSaavn
│  └─ geo-spike.ts          # Phase 0 experiment
├─ vercel.json
├─ CLAUDE.md
└─ package.json
```

---

## 7. Location design (the core feature)

### 7.1 GeoContext

```ts
type GeoContext = {
  countryCode: string;   // "IN"
  stateCode: string;     // "TN"
  state: string;         // "Tamil Nadu"
  city: string;          // "Chennai"
  pin: string;           // "600001"
  lat?: string; lon?: string;
  source: "query" | "headers" | "default";
};
```

Resolve in this order:
1. **Query override:** `?city=Hyderabad&state=TG` (state optional; city alone is allowed). Used by a city picker in the UI, by tests, and to make responses CDN-cacheable by URL.
2. **Vercel headers:** `x-vercel-ip-city` (run `decodeURIComponent`), `x-vercel-ip-country-region`, `x-vercel-ip-postal-code`, `x-vercel-ip-latitude`, `x-vercel-ip-longitude`.
3. **Default:** Chennai, TN, 600001.

Map ISO codes to the state names JioSaavn uses (`regions-in.ts`). Cover all states and union territories, and accept both `TG` and `TS` for Telangana. Non-IN country: still send `CC` and city; JioSaavn may return no `city_mod`, which the service must handle.

### 7.2 Outgoing IP ("egress IP")

JioSaavn trusts the cookie only if its IP equals the IP our request comes from, so the backend must know its own outgoing IP.

`getEgressIp({ force?: boolean })`:
1. Return the in-memory value if it's under 5 minutes old and not `force`.
2. **Primary (verify in Phase 0):** call `webapi.getLaunchData` with **no** cookies and read the `geo` value from JioSaavn's `Set-Cookie` header. Its first field is the IP JioSaavn sees, which is exactly what must match.
3. **Fallback:** `GET https://api.ipify.org?format=json` (one with an IPv6 option too, since JioSaavn showed an IPv6 address for a home connection; match whichever family JioSaavn reports).
4. Deduplicate concurrent calls (one in-flight promise per instance).

### 7.3 Cookie builder

```ts
buildCookie(ip, geo, lang) =
  `gdpr_acceptance=true; DL=english; L=${enc(lang)}; ` +
  `geo=${enc(ip)}%2C${geo.countryCode}%2C${enc(geo.state)}%2C${enc(geo.city)}%2C${geo.pin}; ` +
  (geo.lat ? `mm_latlong=${geo.lat}%2C${geo.lon}; ` : "")
```

Keep the IP exactly as JioSaavn reports it (dots for IPv4, colons for IPv6, URL-encoded). **Never** swap dots for colons.

### 7.4 Verify, retry and report

After each launch-data call:
- `matched = normalize(city_mod.title).includes(normalize(geo.city))` (case- and diacritics-insensitive).
- If not matched: `getEgressIp({force:true})`, rebuild the cookie, retry **once**.
- Still not matched: return the data anyway with `location.matched=false` and log `geo_mismatch {requested, got, egressIp}`. Do **not** cache a mismatched feed under the requested city's key for longer than 2 minutes.
- Track the match rate in logs (`geo_match`/`geo_mismatch` counters) to catch it if JioSaavn changes behaviour.

### 7.5 Fallback plan if Phase 0 fails

If JioSaavn refuses city cookies from Vercel's data-centre IPs even when the IP matches (all options are free, §3.1):
1. **Immediately: region-level.** Region `bom1` only, so everyone gets the feed for wherever JioSaavn places the Vercel IP, and the UI labels it honestly ("Trending in Mumbai"). Ship this so the app works.
2. **Then: Oracle Cloud Always Free VM in Mumbai.** Same Hono app via `@hono/node-server` + Caddy. The egress IP becomes a constant (`EGRESS_IP_OVERRIDE`); §7.4 still applies. Claude Code prepares everything (`deploy/oracle/`: setup script, systemd unit, Caddyfile, README with exact console steps); PTR only does the Oracle sign-up and pastes the VM's IP and SSH key. Vercel can stay as the public entry and proxy only the `/v1/home*` calls to the VM, or the VM can serve everything.
3. **Alternative to the VM:** run the geo-sensitive call from the user's device in a future mobile app (no server IP involved).

Never use Vercel Static IPs or any paid VPS (§3.1). Phase 0 decides; nothing else in the PRD changes.

---

## 8. API specification (v1)

Base path `/v1`. All JSON. Shared rules:
- Pagination: `?page=1&limit=20` (limit max 50); responses include `{ page, limit, total?, hasMore }`.
- Languages: `?lang=tamil,english` (lowercase, comma list, max 5, validated against a known list). **A user-selected `lang` always wins**; state defaults apply only when `lang` is absent (fixes the current bug that overrides `tamil,english`).
- IDs: validated with a regex (alphanumeric, `_`, `-`, `,`), max 64 chars.
- Errors: `application/problem+json` `{ type, title, status, detail, requestId }`.
- Every response has an `x-request-id` header and a `server-timing` header (`saavn;dur=…, cache;desc=hit|miss`).

### 8.1 Endpoints

| Method + path | JioSaavn call(s) | Cache TTL | Notes |
|---|---|---|---|
| `GET /health` | none | none | `{ ok, version, region }` |
| `GET /v1/geo` | none | none (`private`) | Returns `{ city, state, stateCode, country, source }`. **Never** returns an IP |
| `GET /v1/home?lang&city&state` | `webapi.getLaunchData` + `content.getTopSearches` (parallel) | 20 min, SWR 10 min | Ordered `sections[]` + `city` + `location`. Drop `history`, `global_config`, `browse_discover` and all `promo:vx:*` modules |
| `GET /v1/home/city?lang&city&state` | `webapi.getLaunchData` (shares the home cache) | as home | Just the city section |
| `GET /v1/trending?lang` | `content.getTrending` | 15 min | |
| `GET /v1/charts` | from launch data `charts` | as home | |
| `GET /v1/top-searches` | `content.getTopSearches` | 30 min | |
| `GET /v1/search?q` | `autocomplete.get` | 10 min | Grouped: top result, songs, albums, artists, playlists |
| `GET /v1/search/songs?q&page&limit` | `search.getResults` | 10 min | **Paginated, not the old 10-page loop.** Language filter is optional (`filterLang=true`) |
| `GET /v1/search/albums?q&page&limit` | `search.getAlbumResults` | 10 min | |
| `GET /v1/search/artists?q&page&limit` | `search.getArtistResults` | 10 min | |
| `GET /v1/search/playlists?q&page&limit` | `search.getPlaylistResults` | 10 min | Fixes the old route, which reused autocomplete |
| `GET /v1/songs/:id` | `song.getDetails` (`pids`, comma list max 20) | 6 h | Metadata only, no media fields |
| `GET /v1/songs/:id/suggestions?limit` | `webradio.createEntityStation` → `webradio.getSong` | 1 h | Cache the station id per song |
| `GET /v1/albums/:id` | `content.getAlbumDetails` (or `webapi.get` type=album for tokens) | 6 h | Accepts album id or perma token |
| `GET /v1/playlists/:id?page&limit` | `playlist.getDetails` / `webapi.get` type=playlist | 1 h | |
| `GET /v1/artists/:id` | `artist.getArtistPageDetails` / `webapi.get` type=artist | 6 h | Top songs, albums, similar artists |
| `GET /v1/artists/:id/songs?page&sort` | `artist.getArtistMoreSong` | 6 h | |
| `GET /v1/artists/:id/albums?page&sort` | `artist.getArtistMoreAlbum` | 6 h | |
| `GET /v1/radio/featured?lang` | from launch data `radio` | as home | |
| `GET /v1/radio/:stationId/songs?limit` | `webradio.getSong` | none (stations are dynamic) | |
| `POST /v1/radio/stations` `{type:"song"\|"pid"\|"artist"\|"featured", …}` | `webradio.createEntityStation` / `createStation` / `createArtistStation` / `createFeaturedStation` | none | Returns `{ stationId, songs }` (see §8.3 radio) |
| `GET /v1/resolve?token&type` | `webapi.get` | 6 h | Turns a JioSaavn perma token/link into a typed item |
| `GET /v1/sections/:source?…` | allowlisted `modules[*].source` calls | 1 h | Replaces the old `/otherDetails` open proxy |
| `POST /v1/auth/login` | none (Supabase) | none | Username or email login (§8.3) |

**Allowlist rule:** `saavn/endpoints.ts` holds the only list of `__call` values. There is **no** generic "pass any call" route (the current `/otherDetails/:title/:source/:data` lets anyone call any JioSaavn method; remove it).

Confirm each JioSaavn call name and parameter against a recorded fixture before implementing (`scripts/record-fixtures.ts`). The table reflects calls used by TuneTrek and `sumitkolhe/jiosaavn-api`; JioSaavn may have renamed some.

### 8.2 Normalised shapes (Zod)

```ts
Image   = { small: url50, medium: url150, large: url500 }   // always https
ArtistRef = { id, name, role?, image?, permaUrl }
Song    = { id, type:"song", title, subtitle, album:{id,name}|null, artists:ArtistRef[],
            language, year, releaseDate?, durationSec, explicit, playCount?,
            label?, image:Image, permaUrl }
Album   = { id, type:"album", title, artists, year, language, songCount, image, permaUrl, songs?: Song[] }
Playlist= { id, type:"playlist", title, subtitle, songCount, followers?, image, permaUrl, songs?: Song[] }
Artist  = { id, type:"artist", name, image, followers?, isVerified?, bio?, topSongs?, topAlbums?, similar?, permaUrl }
Card    = Song | Album | Playlist | Artist | { type:"radio_station"|"chart"|"mix", id, title, image, permaUrl }
Section = { key, title, subtitle?, position, items: Card[] }
Home    = { location:{city,state,matched,source}, city: Section|null, sections: Section[], updatedAt }
```

Normalisation rules:
- Decode HTML entities in every string (JioSaavn returns `&quot;`, `&amp;`, `&#039;`).
- Upgrade images: swap `50x50`/`150x150` for each size and `http://` for `https://`.
- Turn number-like strings into numbers (`duration`, `year`, `play_count`, `list_count`).
- **Strip** `encrypted_media_url`, `media_preview_url`, `vlink`, `rights`, `encrypted_drm_media_url` and any `*_media_*` field.
- Unknown `type` → keep as a generic Card; never throw on a new type.
- Section order: JioSaavn's `modules[key].position`; insert `top_searches` after `new_trending`.

### 8.3 Feature checklist: what the old backend can do, and where v2 covers it

Source: `Paattubooku/tunetrek-backend` (`src/routes/*.js`, `src/controllers/*.js`), read on 3 Dec 2026.

**How to use this table:** the old repo is a **reference for features only**. Do **not** port its code, folder layout, route paths, response shapes, JioSaavn call choices, `ctx` values or loops. For every feature, pick whatever gives the fastest, cleanest result: different JioSaavn calls, fewer calls, merged or split endpoints, parallel requests, prefetching, smarter caching. The "v2 route" column is the suggested design, not a requirement; change it when you find something better, and record why in `docs/decisions/`.

**Done means:** every **capability** below (except `/mediaURL`) is available somewhere in v2, tested, and at least as fast as today. The "What it does today" column describes behaviour to understand, not to copy.

**Music** (`musicRoutes.js` → `musicController.js`)

| Current route | What it does today | v2 route | Fixes |
|---|---|---|---|
| `GET /` | `webapi.getLaunchData` + `content.getTopSearches`, sections renamed by title, "Top Hits" inserted after "Trending Now", `_metadata.userLocation` | `GET /v1/home` | City works (§7); user `lang` no longer overridden; no IP in response; ip-api.com removed; cached |
| `GET /details/:id/:type/:p?/:n?` | Generic `webapi.get` by perma token + type; for songs returns only the **first** song merged with `modules` | `GET /v1/songs/:id`, `/v1/albums/:id`, `/v1/playlists/:id`, `/v1/artists/:id` (each accepts id **or** perma token) + `GET /v1/resolve?token=&type=` for links | Typed per resource; song response includes `modules` (related sections) as `related: Section[]` |
| `GET /otherDetails/:title/:source/:data` | **Calls any `__call` the client sends** with raw query string; wraps result as `{ [title]: data }` | `GET /v1/sections/:source?…` restricted to the `source` values JioSaavn returns in `modules[*].source` / `view_more` for song, album, artist pages (e.g. "more from artist", "similar albums"), each in the allowlist | Open proxy removed |
| `GET /topsearch` | `content.getTopSearches` | `GET /v1/top-searches` | Cached 30 min |
| `GET /search?q` | `autocomplete.get`, keeps topquery/albums/songs/playlists/artists, renames, sorts by `position` | `GET /v1/search?q` | Grouped results (top, songs, albums, artists, playlists), normalised items |
| `GET /search/songs/:query` | `search.getResults` (ctx `wap6dot0`), **loops up to 10 pages × 50 sequentially**, filters by `language` | `GET /v1/search/songs?q&page&limit&lang` | Paginated (one upstream call per request); language filter optional; query URL-encoded (today it isn't) |
| `GET /search/albums/:query` | Same loop with `search.getAlbumResults` | `GET /v1/search/albums?q&page&limit&lang` | Same |
| `GET /search/playlists/:query` | Actually calls `autocomplete.get` (wrong call) | `GET /v1/search/playlists?q&page&limit` | Uses `search.getPlaylistResults` |
| (none) | n/a | `GET /v1/search/artists?q&page&limit` | New |
| `GET /song/:id` | `song.getDetails` (`pids`) | `GET /v1/songs/:id` (accepts comma list, max 20) | Media fields stripped (§3) |
| `GET /album/:id` | `webapi.get` type=album | `GET /v1/albums/:id` | |
| `GET /playlist/:id` | `playlist.getDetails` (`listid`) | `GET /v1/playlists/:id?page&limit` | Paginated songs |
| `GET /artist/:token?p&sub_type&more&language` | `webapi.get` type=artist, `n_song=50&n_album=50`; `more=true&sub_type=songs\|albums` for pagination; with geo cookie | `GET /v1/artists/:id`, `/v1/artists/:id/songs?page&sort`, `/v1/artists/:id/albums?page&sort` | Artist page, songs and albums with paging and sorting |
| `GET /debug/location` | Returns client IP, raw headers, location | `GET /v1/geo` | No IP, no headers |
| `GET /mediaURL/:id/:urlid` | **Decrypts `encrypted_media_url` (DES) into stream links** | **Not carried over** (§3) | Out of scope |

**Radio** (`radioController.js`)

| Current route | What it does today | v2 route | Fixes |
|---|---|---|---|
| `GET /radio?query&urlid` | `webradio.createEntityStation` (entity_type=queue, ctx `android`) → `webradio.getSong` k=20 + `webapi.get` for the seed song; returns `{ stationId, songs }` with the seed first | `POST /v1/radio/stations {type:"song", songId, seedToken?}` → `{ stationId, songs }` | Station from a song, seed song first in the queue |
| `GET /moreRadio?query&k` | `webradio.getSong` next=1 | `GET /v1/radio/:stationId/songs?limit&next=1` | |
| `GET /radioNew?query` | `webradio.createStation` by `pid` | `POST /v1/radio/stations {type:"pid", pid}` | |
| `GET /radioNew?name&l` | `webradio.createFeaturedStation` (name, language) | `POST /v1/radio/stations {type:"featured", name, lang}` | |
| `GET /radioNew?name&language` | `webradio.createArtistStation`, **but the URL is hardcoded to Ilaiyaraaja + tamil,english** (bug) | `POST /v1/radio/stations {type:"artist", name, artistId?, lang}` | Uses the real name/lang |
| `GET /moreRadioNew/:id/:k` | `webradio.getSong` next=0 (ctx `iphoneapp`) | `GET /v1/radio/:stationId/songs?limit&next=0` | |

Radio notes (things the old code learned the hard way, useful to know, not to copy): JioSaavn's radio responses are objects keyed `"0".."n"` plus `stationid`, each `{ song }`; with `k=1` the shape is `{ song }`. Normalise both to `Song[]`. JioSaavn sometimes returns broken JSON with unescaped quotes (`From "…"`); handle it with a tolerant parser in `saavn/client.ts`, tested against a recorded broken payload. The old code mixes `ctx` values (`android`, `web6dot0`, `iphoneapp`); test which `ctx` gives the best data for each call during the fixture step and pick per call.

Faster designs worth trying (measure, keep what wins):
- **Station creation + first songs in one v2 call**, and prefetch the next batch in the background (`waitUntil`) so "next song" is a cache hit.
- **Home:** return the full feed in one response and prefetch the top 3 playlists'/albums' details into cache so the first tap is instant.
- **Search-as-you-type:** cache `autocomplete.get` per prefix for 10 min; the frontend debounces at 250 ms.
- **Album/playlist pages:** one upstream call each; never loop pages server-side; let the client page.

**Auth and user data** (`authRoutes.js`, `userRoutes.js`, `favoritesRoutes.js`, `recentlyPlayedRoutes.js`). Today: custom `public.users` table with bcrypt hashes, 1-hour JWT, `.or(\`username.eq.${username},…\`)` built from raw input (filter injection), nodemailer reset emails.

| Current route | v2 route | Notes |
|---|---|---|
| `POST /register {username,email,password}` | Supabase Auth `signUp` (client SDK) + `POST /v1/me/profile {username}` | `profiles(user_id, username unique)` table; username uniqueness checked with a parameterised query |
| `POST /login {username,password}` | `POST /v1/auth/login {identifier,password}`: if `identifier` has no `@`, look up the email from `profiles` by username, then `signInWithPassword` | Keeps username login; returns Supabase session |
| `POST /forgot-password {email}` | Supabase `resetPasswordForEmail` | Drops nodemailer and the `reset_token` columns |
| `POST /reset-password {token,newPassword}` | Supabase `updateUser({password})` on the recovery session | |
| `POST /playlist {name,songs}` (auth) | `POST /v1/me/playlists` | Items in `user_playlist_items` |
| `GET /playlists` (auth) | `GET /v1/me/playlists[/:id]` | + rename, delete, add/remove/reorder items |
| `POST /favorites/add {user_id,item_id,type,item_data}` (**no auth**) | `POST /v1/me/favorites {itemId,type,item}` | User from token |
| `POST /favorites/remove {user_id,item_id}` (**no auth**) | `DELETE /v1/me/favorites/:type/:itemId` | |
| `GET /favorites/:user_id` (**no auth**) | `GET /v1/me/favorites?type` | |
| `POST /recently-played/add {user_id,item_id,item_data}` (**no auth**; trims to 50) | `POST /v1/me/recent {songId,item}` | Upsert, keep last 100 |
| `GET /recently-played/:user_id` (**no auth**, last 50) | `GET /v1/me/recent?limit` | |
| `POST /recently-played/clear {user_id}` (**no auth**) | `DELETE /v1/me/recent` | |

**Existing-user migration:** export `public.users` (id, username, email, bcrypt hash) and import into Supabase Auth with the admin API, carrying the existing bcrypt hash so users keep their passwords (confirm the current Supabase admin API accepts a `password_hash` before relying on it; otherwise force a password reset email). Copy `favorites`, `recently_played` and `playlists` rows to the new tables keyed by the new `auth.users` id via an old→new id map. Write it as `scripts/migrate-users.ts`, dry-run first.

**No compatibility layer.** v2 does not serve the old paths or old response shapes. `tunetrek-frontend` moves to the `/v1` API directly (§14 Phase 4).

---

## 9. Performance and resilience

- **Two-level cache** `cached(key, ttl, fn, { swr })`:
  - L1 LRU (max 500 entries, about 50 MB) → L2 runtime cache → origin.
  - **Stale-while-revalidate:** serve stale data and refresh in the background (`waitUntil` from `@vercel/functions`).
  - **Stale-if-error:** if JioSaavn fails and any cached copy exists (up to 24 h old), serve it with a `warning` field.
  - **Single-flight:** concurrent misses for the same key share one upstream promise.
- **Cache keys:** `v2:{endpoint}:{sortedParams}`, with home keyed by `cityKey = slug(state)+":"+slug(city)` and `langKey = sorted langs`. Bump `v2` to invalidate everything.
- **CDN:** URL-keyed public endpoints (search, song, album, playlist, artist, and home **only when `city` is given in the query**) send `Cache-Control: public, s-maxage=<ttl>, stale-while-revalidate=<ttl>`. Header-located `/v1/home` sends `private, no-store`, so the CDN never serves one city's feed to another.
- **Upstream calls:** 5 s timeout, 1 retry with 200–400 ms random delay on network/5xx errors only. At most 8 concurrent JioSaavn calls per instance (`p-limit`). A small circuit breaker opens for 30 s after 5 consecutive failures and serves stale data.
- **Parallelise** independent calls (`Promise.all`), e.g. launch data + top searches.
- Response compression (`hono/compress`) and `etag` middleware.
- Targets (G2): p95 < 150 ms on hits, < 1.8 s on misses; cold start < 500 ms (keep dependencies small; no heavy SDKs on the music path).

---

## 10. Security

- **CORS:** explicit allowlist from env `CORS_ORIGINS` (production frontend, `localhost:5173`, preview pattern). No wildcard with credentials. The old Replit and `mserver-pi` origins go.
- **No IP disclosure:** never return client or egress IPs (the old `/debug/location` and `_metadata.userLocation.ip` leak them).
- **Input validation** on every param (Zod); reject long/odd IDs; strict `__call` allowlist.
- **Rate limit:** per client IP (`x-real-ip`), e.g. 120 req/min, via Upstash Ratelimit on the free Redis, or in-memory per instance (§3.1). Return 429 problem+json.
- **Secrets:** only via env; `env.ts` fails fast if a required value is missing. No default JWT secret (the old code falls back to `"dev_secret"`).
- **User data (Phase 3):** every user route requires a Supabase access token, and the user id **comes from the token, never from the URL/body**. The old `/favorites/:user_id`, `/favorites/add|remove` and `/recently-played/*` have no auth, so anyone can read or edit anyone's data. RLS policies use `auth.uid() = user_id` (the old `using (true)` policies allow everything).

---

## 11. User features (Phase 3)

Supabase Auth (email + Google) replaces the custom register/login/forgot-password, nodemailer and bcrypt code.

Tables (all with RLS `auth.uid() = user_id`):

```sql
create table favorites (
  user_id uuid references auth.users on delete cascade,
  item_id text not null, item_type text not null check (item_type in ('song','album','playlist','artist')),
  item jsonb not null,                  -- normalised Card snapshot (no media fields)
  created_at timestamptz default now(),
  primary key (user_id, item_type, item_id)
);
create table recently_played (
  user_id uuid references auth.users on delete cascade,
  song_id text not null, item jsonb not null,
  played_at timestamptz default now(),
  primary key (user_id, song_id)
);
create index on recently_played (user_id, played_at desc);
create table user_playlists ( id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users on delete cascade, name text not null,
  created_at timestamptz default now() );
create table user_playlist_items ( playlist_id uuid references user_playlists on delete cascade,
  song_id text not null, item jsonb not null, position int not null,
  primary key (playlist_id, song_id) );
```

Routes: `GET/POST/DELETE /v1/me/favorites`, `GET/POST/DELETE /v1/me/recent` (upsert updates `played_at`, keep last 100), `GET/POST/PATCH/DELETE /v1/me/playlists[/:id[/items]]`, plus `GET /v1/me/preferences` (languages, saved city override). Optional later: send a play event `{songId, city}` to build TuneTrek's **own** city charts (§14).

---

## 12. Observability

- Structured JSON logs: `requestId, route, status, durMs, cache (hit|miss|stale), saavnCalls, saavnDurMs, geo.city, geo.matched`.
- Counters in logs: `geo_match`, `geo_mismatch`, `saavn_error`, `circuit_open`.
- `server-timing` header for quick checks in browser DevTools.
- Vercel Observability for p95 and error rate. Alert manually when the geo mismatch rate is above 20% for a day.

---

## 13. Testing and acceptance

| Layer | What | How |
|---|---|---|
| Unit | `buildCookie`, `regions-in`, `languages`, every normaliser, cache single-flight/SWR, `matched` logic | Vitest, pure functions |
| Contract | Each route against recorded fixtures: status, Zod-valid body, no media fields anywhere (`JSON.stringify(body)` has no `encrypted_media_url`) | Vitest + MSW, fixtures in `test/fixtures/saavn/` |
| Geo | Given headers for Mumbai/Hyderabad/Chennai, the cookie contains that city and the egress IP; a mismatch triggers exactly one retry | MSW asserts the request `Cookie` |
| Smoke (live, opt-in) | `SMOKE_BASE_URL=<preview> pnpm test:smoke` hits the real deploy | Runs against preview deploys |
| **Acceptance (G1)** | On a `bom1` preview: `GET /v1/home?city=Mumbai&state=MH`, `?city=Hyderabad&state=TG`, `?city=Chennai&state=TN` → each `city.title` contains its city and `location.matched=true`. **The three item lists differ** | Smoke test + manual check |
| Perf | 50 sequential `/v1/home?city=Chennai` → p95 < 150 ms after the first | `autocannon` against preview |

Fixture refresh: `pnpm fixtures:record` calls JioSaavn and overwrites `test/fixtures` (manual, never in CI).

---

## 14. Delivery plan (phases with exit criteria)

**Phase 0: geo spike (half a day). Must pass before anything else.**
- `scripts/geo-spike.ts` deployed as one Vercel function in `bom1`:
  1. Call launch data with no cookie → log `city_mod.title` and the `Set-Cookie` `geo` value.
  2. Read the egress IP (from Set-Cookie, else ipify) and send `geo=<thatIP>,IN,Telangana,Hyderabad,500001` → log `city_mod.title`.
  3. Repeat for Mumbai and Chennai; repeat 20× over 10 minutes to see how often the egress IP changes.
  4. Check whether Vercel Runtime Cache works on the Hobby plan at no cost; if not, use Upstash (§3.1).
- **Exit:** Hyderabad/Mumbai/Chennai titles all match → continue as written. Otherwise pick a fallback in §7.5 and record the decision in `docs/decisions/0001-egress.md`.

**Phase 1: core API (1–2 days).** Scaffold, env, middleware, `saavn/` client + allowlist + normalisers, cache layer, `/health`, `/v1/geo`, `/v1/home`, `/v1/home/city`, search (all 5), songs, albums, playlists, artists. Unit + contract tests. **Exit:** acceptance test G1 passes on a preview; all contract tests green.

**Phase 2: the rest + hardening (1 day).** Trending, charts, top searches, radio, suggestions; SWR, stale-if-error, circuit breaker, rate limit, CDN headers, OpenAPI `/docs`. **Exit:** perf target G2 met; `/docs` lists every route.

**Phase 3: user features (1–2 days).** Supabase Auth, tables + RLS, `/v1/me/*`. **Exit:** RLS test: user A cannot read or write user B's rows (tested with two real tokens).

**Phase 4: switch over (1 day).** Run `scripts/migrate-users.ts` (dry run, then real). Update `tunetrek-frontend` to the `/v1` routes and shapes (a typed client generated from `/openapi.json` makes this quick), run both backends in parallel for a week, then retire `tunetrek-backend`. **Exit:** every capability in §8.3 except `/mediaURL` is covered, tested and at least as fast as before.

**Later (optional):** record `{songId, city, ts}` play events and compute TuneTrek's **own** "Hot in your city" from them, which removes the JioSaavn geo dependency for that section.

---

## 15. `CLAUDE.md` (copy into the new repo)

```md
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
- NEVER decrypt or expose media/stream URLs: strip encrypted_media_url, media_preview_url,
  vlink, rights and any *_media_* field in normalisers. No song.generateAuthToken. No lyrics.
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
```

---

## 16. Environment variables

| Name | Required | Example |
|---|---|---|
| `CORS_ORIGINS` | yes | `https://tunetrek-frontend.vercel.app,http://localhost:5173` |
| `DEFAULT_CITY` / `DEFAULT_STATE_CODE` / `DEFAULT_PIN` | no | `Chennai` / `TN` / `600001` |
| `EGRESS_IP_OVERRIDE` | no | Set only on a fixed-IP host (§7.5) |
| `CACHE_DRIVER` | no | `upstash` (default) \| `runtime` \| `memory` |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | if `upstash` or rate-limit | |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Phase 3 | |
| `RATE_LIMIT_PER_MIN` | no | `120` |

`vercel.json`:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "regions": ["bom1"]
}
```

---

## 17. Open questions

1. Does JioSaavn trust the city cookie from Vercel's `bom1` data-centre IPs? (Phase 0)
2. Does JioSaavn's `Set-Cookie` reliably include `geo` on `api.php` calls, or only on HTML pages? (Phase 0; ipify is the fallback)
3. How often does Vercel's egress IP change within an instance's lifetime? (Phase 0, 20-sample run)
4. Do smaller cities (e.g. Coimbatore) have their own `city_mod`, or does JioSaavn fall back to the state capital? Log and decide whether to map small cities to the nearest big city.
5. Audio playback: out of scope here; needs a separate, licensed decision.
