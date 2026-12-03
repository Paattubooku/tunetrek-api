# 0006 — Personal playback (stream URLs)

**Owner decision (2026-12-03):** the app is for the owner's personal use, and playback should work like the
old backend's `/mediaURL`. This deliberately overrides PRD §3's "never decrypt or return media/stream URLs"
for one route only. The owner accepts the risk under JioSaavn's terms.

How it is contained:
- Only `GET /v1/me/stream?ids=` returns stream URLs. It requires a signed-in user and can be limited to listed
  accounts with `STREAM_ALLOWED_USER_IDS`. Responses are `private` (never stored by the CDN).
- Public catalog responses are unchanged: normalisers still drop every media field, and the contract tests
  and smoke tests still assert that.
- The encrypted field never leaves the server. Decrypted URLs must be `*.saavncdn.com` and are upgraded to
  https; anything else is dropped.
- No download endpoint and no audio proxying: the browser streams straight from JioSaavn's CDN.

Speed:
- Every song/album/playlist/artist/radio fetch remembers its songs' streams (in-memory LRU, 24 h), so pressing
  play right after opening a page is usually a memory hit.
- Misses for a batch (up to 20 ids, e.g. the whole queue) are one `song.getDetails` call, single-flight.
- Verified access tokens are cached (≤ 5 min, never past expiry), so `/v1/me/*` skips the Supabase round trip.
- Old flow: 2 sequential calls per track (`/details` then `/mediaURL`). New: 1 call, or 0 when prefetched.

DES is disabled in Node 22's OpenSSL 3, so decryption uses `crypto-js`.
