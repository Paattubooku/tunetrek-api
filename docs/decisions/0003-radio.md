# 0003: Radio and suggestions

Verified live on the production deploy (bom1), 2026-12-03:

- `webradio.createEntityStation` needs `entity_id` as a **JSON array string** (`["<songId>"]`) with `entity_type=queue`, ctx `android`. A bare id returns HTTP 500.
- `webradio.getSong` (ctx `android`) returns songs from bom1, but returns `"No new song found for current radio."` when called from the non-India sandbox IP. Radio therefore needs an Indian egress IP, which Vercel `bom1` provides.
- Song station: 21 songs (seed first + 20). Artist station: 20 songs. Featured station needs a real station name from the home `radio` section (e.g. "Jazz"); an arbitrary name like "Tamil" yields 0 songs.
- `reco.getreco` returns `[]` for many songs even from bom1, so `/v1/songs/:id/suggestions` falls back to a song station (station id cached per song for 6 h, seed removed from the result).
- Not done: prefetching the next batch with `waitUntil` (clients can call `GET /v1/radio/:id/songs?next=1`).
