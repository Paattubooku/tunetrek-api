# 0006 — Playback (stream URLs)

**Owner decision (2026-12-03):** playback should work like the old backend's `/mediaURL`. This overrides
PRD §3's "never decrypt or return media/stream URLs" for one route. The owner accepts the risk under
JioSaavn's terms.

- `GET /v1/stream?ids=` (public, up to 20 ids) is the only route that returns stream URLs. Catalog
  responses are unchanged: normalisers still drop every media field, and the contract and smoke tests
  still assert that.
- The encrypted field never leaves the server. Decrypted URLs must be `*.saavncdn.com` and are upgraded
  to https; anything else is dropped.
- No audio proxying: the browser streams straight from JioSaavn's CDN.
- The usual per-IP rate limit applies.

Speed:
- Every song/album/playlist/artist/radio fetch remembers its songs' streams (in-memory LRU, 24 h), so
  pressing play right after opening a page is usually a memory hit.
- Misses for a batch (e.g. the whole queue) are one `song.getDetails` call, single-flight.
- Fully resolved responses are CDN-cached for 1 h (stale-while-revalidate 24 h).
- Old flow: 2 sequential calls per track (`/details` then `/mediaURL`). New: 1 call, or 0 when prefetched.

DES is disabled in Node 22's OpenSSL 3, so decryption uses `crypto-js`.
