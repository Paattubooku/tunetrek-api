import { type Cached, cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
import { langCookie } from "../saavn/cookies.js";
import { CALLS } from "../saavn/endpoints.js";
import { normalizeAlbum, normalizeArtist, normalizePlaylist } from "../saavn/normalize/album.js";
import { normalizeCard } from "../saavn/normalize/card.js";
import { normalizeLaunch, normalizeTopSearches } from "../saavn/normalize/home.js";
import {
  type Autocomplete,
  normalizeAlbumSearch,
  normalizeArtistSearch,
  normalizeAutocomplete,
  normalizePlaylistSearch,
  normalizeSongSearch,
  type SearchPage,
} from "../saavn/normalize/search.js";
import { normalizeSong } from "../saavn/normalize/song.js";
import type { TAlbum, TArtist, TCard, TPlaylist, TSection, TSong } from "../schemas/index.js";
import { notFound } from "./errors.js";
import { createStation, stationSongs } from "./radio.js";
import { rememberStreams } from "./stream.js";

type Raw = Record<string, any>;
const MIN = 60;
const HOUR = 3600;

const call = async <T = Raw>(name: string, params: Record<string, string | number | undefined>, langs?: string[], ctx?: string) =>
  (await saavnFetch<T>(name, params, { ...(langs ? { cookie: langCookie(langs.join(",")) } : {}), ...(ctx ? { ctx } : {}) })).data;

const k = (...p: (string | number | undefined)[]) => `v2:${p.map((x) => x ?? "").join(":")}`;
const isNumeric = (id: string) => /^\d+$/.test(id);

export type Paged<T> = { items: T[]; page: number; limit: number; total?: number; hasMore: boolean };
function paged<T>(r: SearchPage<T>, page: number, limit: number): Paged<T> {
  const hasMore = r.total !== null ? page * limit < r.total : r.items.length === limit;
  return { items: r.items, page, limit, ...(r.total !== null ? { total: r.total } : {}), hasMore };
}

// ---- search ----
export const search = (q: string): Promise<Cached<Autocomplete>> =>
  cached(k("search", q.toLowerCase()), 10 * MIN, async () =>
    normalizeAutocomplete(await call(CALLS.autocomplete, { query: q, includeMetaTags: 1 })),
  );

const searchKind =
  <T>(name: string, kind: string, norm: (r: Raw) => SearchPage<T>) =>
  (q: string, page: number, limit: number, langs?: string[]): Promise<Cached<Paged<T>>> =>
    cached(k(kind, q.toLowerCase(), page, limit, langs?.join(",")), 10 * MIN, async () =>
      paged(norm(await call(name, { q, p: page, n: limit }, langs)), page, limit),
    );

export const searchSongs = searchKind(CALLS.searchSongs, "search:songs", normalizeSongSearch);
export const searchAlbums = searchKind(CALLS.searchAlbums, "search:albums", normalizeAlbumSearch);
export const searchArtists = searchKind(CALLS.searchArtists, "search:artists", normalizeArtistSearch);
export const searchPlaylists = searchKind(CALLS.searchPlaylists, "search:playlists", normalizePlaylistSearch);

// ---- songs ----
export const getSongs = (ids: string[]): Promise<Cached<TSong[]>> =>
  cached(k("songs", ids.join(",")), 6 * HOUR, async () => {
    const r = await call(CALLS.songDetails, { pids: ids.join(",") });
    rememberStreams(r);
    const songs: TSong[] = (r.songs ?? []).filter((s: Raw) => s?.id).map(normalizeSong);
    if (!songs.length) throw notFound("Song");
    return songs;
  });

export const getSuggestions = (id: string, limit: number): Promise<Cached<TSong[]>> =>
  cached(k("suggest", id, limit), HOUR, async () => {
    const reco = await call<Raw[] | Raw>(CALLS.reco, { pid: id, language: "hindi,english" }).catch(() => []);
    const list: Raw[] = Array.isArray(reco) ? reco : [];
    if (list.length)
      return list
        .filter((s) => s?.id)
        .slice(0, limit)
        .map(normalizeSong);
    // reco is empty for many songs: fall back to a song radio station (station id cached per song, 6 h).
    const station = await cached(k("station", id), 6 * HOUR, () => createStation({ type: "song", songId: id }));
    const songs = await stationSongs(station.value, limit + 1).catch(() => [] as TSong[]);
    return songs.filter((s) => s.id !== id).slice(0, limit);
  });

// ---- albums / playlists / artists ----
export const getAlbum = (idOrToken: string): Promise<Cached<TAlbum>> =>
  cached(k("album", idOrToken), 6 * HOUR, async () => {
    const r = isNumeric(idOrToken)
      ? await call(CALLS.albumDetails, { albumid: idOrToken })
      : await call(CALLS.webapiGet, { token: idOrToken, type: "album" });
    if (!r?.id) throw notFound("Album");
    rememberStreams(r);
    return normalizeAlbum(r, true);
  });

export const getPlaylist = (idOrToken: string, page: number, limit: number): Promise<Cached<Paged<TPlaylist>>> =>
  cached(k("playlist", idOrToken, page, limit), HOUR, async () => {
    const r = isNumeric(idOrToken)
      ? await call(CALLS.playlistDetails, { listid: idOrToken, p: page, n: limit })
      : await call(CALLS.webapiGet, { token: idOrToken, type: "playlist", p: page, n: limit });
    if (!r?.id) throw notFound("Playlist");
    rememberStreams(r);
    const pl = normalizePlaylist(r, true);
    const total = pl.songCount ?? undefined;
    return {
      items: [pl],
      page,
      limit,
      ...(total !== undefined ? { total } : {}),
      hasMore: total !== undefined ? page * limit < total : (pl.songs?.length ?? 0) === limit,
    };
  });

export const getArtist = (idOrToken: string): Promise<Cached<TArtist>> =>
  cached(k("artist", idOrToken), 6 * HOUR, async () => {
    const r = isNumeric(idOrToken)
      ? await call(CALLS.artistPage, { artistId: idOrToken })
      : await call(CALLS.webapiGet, { token: idOrToken, type: "artist", n_song: 10, n_album: 10 });
    rememberStreams(r);
    if (!r?.artistId && !r?.id) throw notFound("Artist");
    return normalizeArtist(r, true);
  });

export type ArtistSort = "popularity" | "latest" | "alphabetical";
export const getArtistSongs = (
  id: string,
  page: number,
  sort: ArtistSort,
): Promise<Cached<{ items: TSong[]; page: number; hasMore: boolean }>> =>
  cached(k("artist:songs", id, page, sort), 6 * HOUR, async () => {
    const r = await call(CALLS.artistMoreSongs, {
      artistId: id,
      page: page - 1,
      category: sort === "popularity" ? "popularity" : sort === "latest" ? "latest" : "alphabetical",
      sort_order: sort === "alphabetical" ? "asc" : "desc",
    });
    rememberStreams(r);
    const items: TSong[] = (r.topSongs?.songs ?? []).filter((s: Raw) => s?.id).map(normalizeSong);
    return { items, page, hasMore: r.topSongs?.last_page === false || r.topSongs?.last_page === "false" };
  });

export const getArtistAlbums = (
  id: string,
  page: number,
  sort: ArtistSort,
): Promise<Cached<{ items: TAlbum[]; page: number; hasMore: boolean }>> =>
  cached(k("artist:albums", id, page, sort), 6 * HOUR, async () => {
    const r = await call(CALLS.artistMoreAlbums, {
      artistId: id,
      page: page - 1,
      category: sort === "popularity" ? "popularity" : sort === "latest" ? "latest" : "alphabetical",
      sort_order: sort === "alphabetical" ? "asc" : "desc",
    });
    const items: TAlbum[] = (r.topAlbums?.albums ?? []).filter((a: Raw) => a?.id).map((a: Raw) => normalizeAlbum(a));
    return { items, page, hasMore: r.topAlbums?.last_page === false || r.topAlbums?.last_page === "false" };
  });

// ---- feeds ----
export const getTrending = (langs: string[]): Promise<Cached<TCard[]>> =>
  cached(k("trending", langs.join(",")), 15 * MIN, async () => {
    const r = await call<Raw[]>(CALLS.trending, { entity_type: "song", entity_language: langs[0] ?? "hindi" }, langs);
    return (Array.isArray(r) ? r : []).filter((x) => x?.id).map(normalizeCard);
  });

/** Top searches follow the language cookie (L=tamil gives Tamil top searches), so cache per language. */
export const getTopSearches = (langs: string[] = []): Promise<Cached<TSection>> =>
  cached(k("top-searches", langs.join(",")), 30 * MIN, async () =>
    normalizeTopSearches(await call(CALLS.topSearches, {}, langs.length ? langs : undefined)),
  );

export const resolve = (token: string, type: "song" | "album" | "playlist" | "artist"): Promise<Cached<TCard>> =>
  cached(k("resolve", type, token), 6 * HOUR, async () => {
    const r = await call(CALLS.webapiGet, {
      token,
      type,
      n_song: type === "artist" ? 10 : undefined,
      n_album: type === "artist" ? 10 : undefined,
    });
    if (!r || (!r.id && !r.artistId && !r.songs)) throw notFound("Item");
    if (type === "song") {
      const s = (r.songs ?? [])[0];
      if (!s) throw notFound("Song");
      return normalizeSong(s);
    }
    if (type === "album") return normalizeAlbum(r, true);
    if (type === "playlist") return normalizePlaylist(r, true);
    return normalizeArtist(r, true);
  });

export { normalizeLaunch };
