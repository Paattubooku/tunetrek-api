import { readFileSync } from "node:fs";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";

export const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/saavn/${name}.json`, import.meta.url), "utf8"));

export const EGRESS = "203.0.113.7";
export type Seen = { call: string; cookie: string | null; params: URLSearchParams };
export const seen: Seen[] = [];

const CITY_FX: Record<string, string> = { Chennai: "launch-chennai", Mumbai: "launch-mumbai", Hyderabad: "launch-hyderabad" };

/** Launch data follows the cookie like JioSaavn does: trusted only when the cookie IP is the egress IP. */
function launch(cookie: string | null) {
  const m = cookie?.match(/geo=([^;]+)/);
  if (!m) {
    return HttpResponse.json(fx("launch-chennai"), {
      headers: { "set-cookie": `geo=${encodeURIComponent(EGRESS)}%2CIN%2CTamil%20Nadu%2CChennai%2C600001; Path=/` },
    });
  }
  const [ip, , , city] = decodeURIComponent(m[1] as string).split(",");
  // A suburb JioSaavn has no city section for.
  if (city === "Tambaram") {
    const { city_mod: _c, modules, ...rest } = fx("launch-chennai");
    const { city_mod: _m, ...mods } = modules;
    return HttpResponse.json({ ...rest, modules: mods });
  }
  const file = ip === (globalThis as any).__trustedIp ? CITY_FX[city as string] : "launch-chennai";
  return HttpResponse.json(fx(file ?? "launch-chennai"));
}

const FIXTURE_BY_CALL: Record<string, string> = {
  "content.getTopSearches": "top-searches",
  "content.getTrending": "trending",
  "autocomplete.get": "autocomplete",
  "search.getResults": "search-songs",
  "search.getAlbumResults": "search-albums",
  "search.getArtistResults": "search-artists",
  "search.getPlaylistResults": "search-playlists",
  "song.getDetails": "song-details",
  "content.getAlbumDetails": "album-details",
  "playlist.getDetails": "playlist-details",
  "artist.getArtistPageDetails": "artist-page",
  "artist.getArtistMoreSong": "artist-more-songs",
  "artist.getArtistMoreAlbum": "artist-more-albums",
  "reco.getAlbumReco": "reco-album",
  "reco.getPlaylistReco": "reco-playlist",
  "search.topAlbumsoftheYear": "top-albums-year",
  "search.artistOtherTopSongs": "artist-other-songs",
};

export const server = setupServer(
  http.get("https://www.jiosaavn.com/api.php", ({ request }) => {
    const u = new URL(request.url);
    const call = u.searchParams.get("__call") ?? "";
    const cookie = request.headers.get("cookie");
    seen.push({ call, cookie, params: u.searchParams });
    if (call === "webapi.getLaunchData") return launch(cookie);
    if (call === "webapi.get") {
      const t = u.searchParams.get("type");
      return HttpResponse.json(fx(t === "album" ? "album-webapi" : t === "artist" ? "artist-webapi" : "song-webapi"));
    }
    if (call === "reco.getreco") return HttpResponse.json([]);
    if (call === "content.getTrending" && u.searchParams.get("entity_type") === "album") return HttpResponse.json(fx("trending-album"));
    if (call === "webradio.getFeaturedStations") return HttpResponse.json(fx("radio-directory"));
    if (call.startsWith("webradio.create")) return HttpResponse.json({ stationid: "st-1" });
    if (call === "webradio.getSong") {
      const [a, b, c] = fx("search-songs").results;
      return HttpResponse.json({ stationid: "st-1", 0: { song: a }, 1: { song: b }, 2: { song: c } });
    }
    const f = FIXTURE_BY_CALL[call];
    return f ? HttpResponse.json(fx(f)) : HttpResponse.json({ error: "unmocked" }, { status: 500 });
  }),
);

export function trustIp(ip: string) {
  (globalThis as any).__trustedIp = ip;
}
