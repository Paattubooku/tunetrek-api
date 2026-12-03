import type { TAlbum, TArtist, TCard, TPlaylist, TSong } from "../../schemas/index.js";
import { normalizeAlbum, normalizeArtist, normalizePlaylist } from "./album.js";
import { normalizeCard } from "./card.js";
import { normalizeSong } from "./song.js";

type Raw = Record<string, any>;

const list = (g: Raw | undefined): Raw[] => (Array.isArray(g?.data) ? g.data : []);

export type Autocomplete = { top: TCard[]; songs: TCard[]; albums: TCard[]; artists: TCard[]; playlists: TCard[] };

export function normalizeAutocomplete(raw: Raw): Autocomplete {
  const pos = (g: Raw | undefined) => (typeof g?.position === "number" ? g.position : 0);
  void pos;
  return {
    top: list(raw.topquery).map(normalizeCard),
    songs: list(raw.songs).map(normalizeCard),
    albums: list(raw.albums).map(normalizeCard),
    artists: list(raw.artists).map(normalizeCard),
    playlists: list(raw.playlists).map(normalizeCard),
  };
}

export type SearchPage<T> = { items: T[]; total: number | null };
const total = (r: Raw) => (r.total === undefined ? null : Number(r.total));

export const normalizeSongSearch = (r: Raw): SearchPage<TSong> => ({
  items: (r.results ?? []).filter((x: Raw) => x?.id).map(normalizeSong),
  total: total(r),
});
export const normalizeAlbumSearch = (r: Raw): SearchPage<TAlbum> => ({
  items: (r.results ?? []).filter((x: Raw) => x?.id).map((x: Raw) => normalizeAlbum(x)),
  total: total(r),
});
export const normalizeArtistSearch = (r: Raw): SearchPage<TArtist> => ({
  items: (r.results ?? []).filter((x: Raw) => x?.id).map((x: Raw) => normalizeArtist(x)),
  total: total(r),
});
export const normalizePlaylistSearch = (r: Raw): SearchPage<TPlaylist> => ({
  items: (r.results ?? []).filter((x: Raw) => x?.id).map((x: Raw) => normalizePlaylist(x)),
  total: total(r),
});
