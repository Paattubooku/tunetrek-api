# 0008: Importing an Apple Music library through an iPhone Shortcut

## Decision
Apple Music has no free server-side API for a user's library (MusicKit needs a paid Apple
Developer membership), so the library is read on the iPhone by a Shortcut and sent to TuneTrek.

1. The signed-in app makes an **import code** (`POST /v1/me/import-code`): 18 random bytes,
   shown once, stored only as a SHA-256 hash in `import_codes`. A new code replaces the old one.
2. The Shortcut sends each list (whole library, Favourite Songs, or one playlist) to
   `POST /v1/import/apple-music` with the code. Body: `code`, `kind`, `name`, `songs` as plain
   text, one song per line `title ||| artist ||| album ||| duration` (easy to build in Shortcuts).
   The API hashes the code and calls the security-definer `import_upload`, which stores an
   `import_jobs` row for the code's owner. That function is the only way to create a job.
3. The signed-in app calls `POST /v1/me/imports/step` until it returns `job: null`. Each call
   matches 12 songs (6 at a time) with the catalogue search and saves them with the user's own
   token (RLS): Favourite Songs → Liked songs; the library → a playlist "Apple Music library";
   each playlist → a playlist of the same name (reused if it exists, items upserted).

## Matching (src/import/match.ts)
Search "clean title + first artist", then "clean title + album". Score = title words (0.6) +
best artist match (0.3) + album (0.1), ±0.1/−0.25 for length within 4 s / over 30 s off.
Penalties: no shared artist (−0.25), karaoke/remix/lofi/cover… unless the source title says so
(−0.3). Accept above 0.62. Unmatched songs are kept (up to 2000 per list) for the app to show.

## Why not do it all in the upload request
A large library is thousands of searches; a serverless call can't run that long and the free
plan has no background workers. Driving it from the open app keeps it free and resumable.

## Security
- The code only uploads lists; it can't read anything. Revocable (`DELETE /v1/me/import-code`).
- `import_upload` is callable by `anon` on purpose (the Shortcut has no session); without a
  matching hash it raises `28000`. Jobs can't be inserted directly (no insert policy).
- Uploads are rate-limited (40/min/IP), capped at 10,000 songs and 200 chars per field.
