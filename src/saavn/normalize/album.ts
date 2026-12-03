import type { TAlbum, TArtist, TPlaylist } from "../../schemas/index.js";
import { artistsFrom, decode, https, image, num } from "./common.js";
import { normalizeSong } from "./song.js";

type Raw = Record<string, any>;

export function normalizeAlbum(r: Raw, withSongs = false): TAlbum {
  const info: Raw = r.more_info ?? {};
  const songs = withSongs && Array.isArray(r.list) ? r.list.filter((s: Raw) => s?.id).map(normalizeSong) : undefined;
  return {
    id: String(r.id),
    type: "album",
    title: decode(r.title),
    artists: artistsFrom(info),
    year: num(r.year),
    language: String(r.language ?? ""),
    songCount: num(info.song_count) ?? num(r.list_count),
    image: image(r.image),
    permaUrl: https(String(r.perma_url ?? "")),
    ...(songs ? { songs } : {}),
  };
}

export function normalizePlaylist(r: Raw, withSongs = false): TPlaylist {
  const info: Raw = r.more_info ?? {};
  const songs = withSongs && Array.isArray(r.list) ? r.list.filter((s: Raw) => s?.id).map(normalizeSong) : undefined;
  const followers = num(info.follower_count);
  return {
    id: String(r.id),
    type: "playlist",
    title: decode(r.title),
    subtitle: decode(r.subtitle || r.header_desc),
    songCount: num(r.list_count) ?? num(info.song_count) ?? num(r.numsongs),
    ...(followers !== null ? { followers } : {}),
    image: image(r.image),
    permaUrl: https(String(r.perma_url ?? "")),
    ...(songs ? { songs } : {}),
  };
}

export function normalizeArtist(r: Raw, detail = false): TArtist {
  const id = String(r.artistId ?? r.id ?? "");
  const followers = num(r.follower_count);
  const bioParts = typeof r.bio === "string" && r.bio.startsWith("[") ? safeBio(r.bio) : decode(r.bio);
  return {
    id,
    type: "artist",
    name: decode(r.name),
    image: image(r.image),
    ...(followers !== null ? { followers } : {}),
    ...(r.isVerified !== undefined ? { isVerified: r.isVerified === true || r.isVerified === "True" || r.isVerified === "true" } : {}),
    ...(detail && bioParts ? { bio: bioParts } : {}),
    ...(detail && Array.isArray(r.topSongs) ? { topSongs: r.topSongs.filter((s: Raw) => s?.id).map(normalizeSong) } : {}),
    ...(detail && Array.isArray(r.topAlbums)
      ? { topAlbums: r.topAlbums.filter((a: Raw) => a?.id).map((a: Raw) => normalizeAlbum(a)) }
      : {}),
    ...(detail && Array.isArray(r.similarArtists) ? { similar: r.similarArtists.map((a: Raw) => normalizeArtist(a)) } : {}),
    permaUrl: https(String(r.perma_url ?? r.urls?.albums ?? "")),
  };
}

function safeBio(s: string): string {
  try {
    const arr = JSON.parse(s) as Array<{ text?: string }>;
    return arr
      .map((x) => decode(x.text))
      .filter(Boolean)
      .join("\n\n");
  } catch {
    return "";
  }
}
