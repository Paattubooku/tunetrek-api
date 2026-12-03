// Manual: pnpm fixtures:record. Overwrites test/fixtures/saavn/*. Never run in CI.
import { mkdirSync, writeFileSync } from "node:fs";
import { saavnFetch } from "../src/saavn/client.js";
import { buildCookie } from "../src/saavn/cookies.js";
import { ipFromSetCookie } from "../src/saavn/egress.js";
import { CALLS } from "../src/saavn/endpoints.js";

const dir = new URL("../test/fixtures/saavn/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const save = (name: string, data: unknown) => {
  writeFileSync(`${dir}${name}.json`, `${JSON.stringify(data, null, 1)}\n`);
  console.log("saved", name, JSON.stringify(data).length);
};
const tryCall = async (name: string, call: string, params: Record<string, string | number>, ctx = "web6dot0", cookie?: string) => {
  try {
    const r = await saavnFetch(call, params, { ctx, ...(cookie ? { cookie } : {}) });
    save(name, r.data);
    return r.data as any;
  } catch (e) {
    console.log("FAILED", name, String(e));
    return null;
  }
};

const probe = await saavnFetch(CALLS.launch, {}, { retries: 0 });
const ip = ipFromSetCookie(probe.setCookie) ?? "127.0.0.1";
const geo = (city: string, state: string, pin: string) => ({ countryCode: "IN", city, state, pin });
for (const [city, state, pin] of [
  ["Chennai", "Tamil Nadu", "600001"],
  ["Mumbai", "Maharashtra", "400001"],
  ["Hyderabad", "Telangana", "500001"],
] as const) {
  const d = await tryCall(
    `launch-${city.toLowerCase()}`,
    CALLS.launch,
    {},
    "web6dot0",
    buildCookie(ip, geo(city, state, pin), "tamil,english"),
  );
  console.log(city, d?.modules?.city_mod?.title ?? "(no city_mod)");
}
const launch = (await saavnFetch(CALLS.launch, {}, { cookie: buildCookie(ip, geo("Chennai", "Tamil Nadu", "600001"), "tamil,english") }))
  .data as any;
await tryCall("top-searches", CALLS.topSearches, {});
await tryCall("trending", CALLS.trending, { entity_type: "song", entity_language: "tamil" });
await tryCall("autocomplete", CALLS.autocomplete, { query: "anirudh", includeMetaTags: 1 });
await tryCall("search-songs", CALLS.searchSongs, { q: "anirudh", p: 1, n: 5 });
await tryCall("search-albums", CALLS.searchAlbums, { q: "anirudh", p: 1, n: 5 });
await tryCall("search-artists", CALLS.searchArtists, { q: "anirudh", p: 1, n: 5 });
await tryCall("search-playlists", CALLS.searchPlaylists, { q: "tamil hits", p: 1, n: 5 });

const search = JSON.parse(JSON.stringify(launch));
const firstOf = (type: string) => {
  for (const m of Object.values(launch.modules ?? {}) as any[]) {
    void m;
  }
  for (const key of Object.keys(launch)) {
    const arr = launch[key];
    if (Array.isArray(arr)) {
      const hit = arr.find((x: any) => x?.type === type);
      if (hit) return hit;
    }
  }
  return null;
};
void search;
const song = firstOf("song");
const album = firstOf("album");
const playlist = firstOf("playlist");
console.log("seeds", song?.id, album?.id, playlist?.id);
const songSearch = JSON.parse((await import("node:fs")).readFileSync(`${dir}search-songs.json`, "utf8"));
const sid = songSearch.results?.[0]?.id ?? song?.id;
const sTok = songSearch.results?.[0]?.perma_url?.split("/").pop();
await tryCall("song-details", CALLS.songDetails, { pids: sid });
await tryCall("song-webapi", CALLS.webapiGet, { token: sTok ?? "", type: "song" });
const aSearch = JSON.parse((await import("node:fs")).readFileSync(`${dir}search-albums.json`, "utf8"));
const aTok = aSearch.results?.[0]?.perma_url?.split("/").pop();
await tryCall("album-webapi", CALLS.webapiGet, { token: aTok ?? "", type: "album" });
await tryCall("album-details", CALLS.albumDetails, { albumid: aSearch.results?.[0]?.id ?? album?.id });
const pSearch = JSON.parse((await import("node:fs")).readFileSync(`${dir}search-playlists.json`, "utf8"));
await tryCall("playlist-details", CALLS.playlistDetails, { listid: pSearch.results?.[0]?.id ?? playlist?.id, p: 1, n: 10 });
const arSearch = JSON.parse((await import("node:fs")).readFileSync(`${dir}search-artists.json`, "utf8"));
const arTok = arSearch.results?.[0]?.perma_url?.split("/").pop();
const arId = arSearch.results?.[0]?.id;
await tryCall("artist-webapi", CALLS.webapiGet, { token: arTok ?? "", type: "artist", n_song: 10, n_album: 10 });
await tryCall("artist-page", CALLS.artistPage, { artistId: arId ?? "" });
await tryCall("artist-more-songs", CALLS.artistMoreSongs, { artistId: arId ?? "", page: 1, sort_order: "desc", category: "popularity" });
await tryCall("artist-more-albums", CALLS.artistMoreAlbums, { artistId: arId ?? "", page: 1, sort_order: "desc", category: "popularity" });
const st = await tryCall("radio-create", CALLS.radioCreateEntity, { entity_id: sid, entity_type: "queue" }, "android");
const stationId = st?.stationid;
if (stationId) await tryCall("radio-songs", CALLS.radioSongs, { stationid: stationId, k: 5 }, "android");
await tryCall(
  "radio-artist",
  CALLS.radioCreateArtist,
  { name: "Anirudh Ravichander", query: "Anirudh Ravichander", language: "tamil" },
  "android",
);
await tryCall("radio-featured", CALLS.radioCreateFeatured, { name: "Tamil", language: "tamil" }, "android");
