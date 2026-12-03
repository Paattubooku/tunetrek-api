# Old backend → v2 endpoint map

Every route of `tunetrek-backend` (and the `mserver-pi` routes the frontend called) and its v2 replacement.

| Old | v2 | What's better |
|---|---|---|
| `GET /?language=` | `GET /v1/home?city=&state=&lang=` | City verified against JioSaavn's answer; CDN-shared per city; SWR 24 h |
| `GET /details/:id/song` | `GET /v1/songs/{id}` (comma list ≤ 20) | Metadata only; 6 h cache |
| `GET /details/:id/album` | `GET /v1/albums/{id}` (id or perma token) | One shape for id and token |
| `GET /details/:id/playlist/:p/:n` | `GET /v1/playlists/{id}?page=&limit=` | Paged, `hasMore` |
| `GET /details/:id/artist`, `GET /artist/:token?p=&sub_type=&more=` | `GET /v1/artists/{id}`, `/v1/artists/{id}/songs?page=&sort=`, `/v1/artists/{id}/albums?page=&sort=` | Separate paged lists |
| `GET /otherDetails/:title/:source/:data` (relayed any `__call`) | `GET /v1/albums/{id}/related`, `/v1/playlists/{id}/related`, `/v1/songs/{id}/related` | One call instead of N; allowlisted calls; parallel; prefetched while the detail page loads |
| `GET /topsearch` | `GET /v1/top-searches` (also inside `/v1/home`) | Cached 30 min |
| `GET /search?q=` | `GET /v1/search?q=` | Cached 10 min per query |
| `GET /search/songs/:q`, `/search/albums/:q`, `/search/playlists/:q` (up to 10 sequential upstream pages) | `GET /v1/search/{songs,albums,artists,playlists}?q=&page=` | One upstream call per page |
| `GET /song/:id`, `/album/:id`, `/playlist/:id` | same as `/details` rows above | |
| `GET /radio`, `/radioNew` | `POST /v1/radio/stations {type: song\|pid\|artist\|featured}` | One endpoint, returns first songs |
| `GET /moreRadio`, `/moreRadioNew/:id/:k` | `GET /v1/radio/{stationId}/songs?limit=&next=` | |
| — | `GET /v1/radio/featured`, `GET /v1/trending`, `GET /v1/charts`, `GET /v1/songs/{id}/suggestions`, `GET /v1/resolve` | New |
| `GET /debug/location` | `GET /v1/geo` | |
| `POST /register` | `POST /v1/auth/register`, `GET /v1/auth/username-available` | Supabase Auth; username claimed atomically by a DB trigger |
| `POST /login` | `POST /v1/auth/login` (username or e-mail) | Generic 401, no enumeration |
| `POST /forgot-password` | `POST /v1/auth/forgot-password` | Always `ok` (no enumeration); Supabase e-mail |
| `POST /reset-password` | `PUT /v1/me/password` (bearer from the reset link) | |
| — | `POST /v1/auth/refresh`, `POST /v1/auth/logout` | New |
| `GET /favorites/:user_id`, `POST /favorites/add`, `POST /favorites/remove` | `GET/POST /v1/me/favorites`, `DELETE /v1/me/favorites/{type}/{id}` | User from the token (old trusted `user_id` from the client) + RLS |
| `/recently-played/:user_id`, `/add`, `/clear` | `GET/POST/DELETE /v1/me/recent` | Same |
| `POST /playlist`, `GET /playlists` | `/v1/me/playlists` CRUD, items, order | Same |
| `GET /mediaURL/:id/:urlid` (+ `/details` first) | `GET /v1/me/stream?ids=a,b,c` (signed-in only) | One call for the whole queue instead of two per track; usually served from memory. Owner decision, see `decisions/0006-playback.md` |
