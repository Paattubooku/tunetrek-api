import pLimit from "p-limit";
import { type Cached, cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
import { CALLS } from "../saavn/endpoints.js";
import { normalizeCard } from "../saavn/normalize/card.js";
import { image } from "../saavn/normalize/common.js";
import type { TArtistRef, TCard, TSection } from "../schemas/index.js";
import { getAlbum, getPlaylist, getSongs, getSuggestions } from "./catalog.js";
import { notFound } from "./errors.js";

/**
 * "More like this" rows for album, playlist and song pages: replaces the old `/otherDetails`
 * proxy (which relayed any `__call` the client sent) and its N+1 client waterfall. Each module's
 * call and params are fixed here and derived from our own normalised detail; modules are fetched
 * in parallel, cached individually, and a failing module is dropped rather than failing the page.
 */
type Raw = Record<string, any>;
type Mod = { key: string; title: string; call: string; params: Record<string, string | number> };

const HOUR = 3600;
const MAX_ITEMS = 20;
const k = (...p: (string | number)[]) => `v2:related:${p.join(":")}`;
const limit = pLimit(4);

async function fetchModule(m: Mod): Promise<TCard[]> {
  const r = await cached(k("mod", m.call, JSON.stringify(m.params)), 6 * HOUR, async () => {
    const res = await saavnFetch<Raw>(m.call, m.params);
    const list: Raw[] = Array.isArray(res.data) ? res.data : [];
    return list.slice(0, MAX_ITEMS).map((x) => normalizeCard(x));
  });
  return r.value;
}

async function build(mods: Mod[], extra: TSection[] = []): Promise<TSection[]> {
  const results = await Promise.allSettled(mods.map((m) => limit(() => fetchModule(m))));
  const sections: TSection[] = [];
  results.forEach((r, i) => {
    const m = mods[i] as Mod;
    if (r.status === "fulfilled" && r.value.length) sections.push({ key: m.key, title: m.title, position: 0, items: r.value });
  });
  return [...sections, ...extra].map((s, i) => ({ ...s, position: i + 1 }));
}

function artistsSection(artists: TArtistRef[]): TSection[] {
  const seen = new Set<string>();
  const items: TCard[] = [];
  for (const a of artists) {
    if (!a.id || seen.has(a.id)) continue;
    seen.add(a.id);
    items.push({ type: "artist", id: a.id, name: a.name, image: a.image ?? image(undefined), permaUrl: a.permaUrl });
  }
  return items.length ? [{ key: "artists", title: "Artists", position: 0, items }] : [];
}

export const albumRelated = (idOrToken: string): Promise<Cached<TSection[]>> =>
  cached(k("album", idOrToken), 6 * HOUR, async () => {
    const a = (await getAlbum(idOrToken)).value;
    const mods: Mod[] = [{ key: "reco", title: "You Might Like", call: CALLS.recoAlbum, params: { albumid: a.id } }];
    if (a.language) {
      mods.push({
        key: "trending",
        title: "Currently Trending Albums",
        call: CALLS.trending,
        params: { entity_type: "album", entity_language: a.language },
      });
      if (a.year)
        mods.push({
          key: "sameYear",
          title: `Top Albums from ${a.year}`,
          call: CALLS.topAlbumsOfYear,
          params: { album_year: a.year, album_lang: a.language },
        });
    }
    return build(mods, artistsSection(a.artists));
  });

/** `listId` (numeric) skips the detail lookup when the caller already has it (prefetch). */
export const playlistRelated = (idOrToken: string, lang: string, listId?: string): Promise<Cached<TSection[]>> =>
  cached(k("playlist", idOrToken, lang), 6 * HOUR, async () => {
    const id = listId ?? (/^\d+$/.test(idOrToken) ? idOrToken : (await getPlaylist(idOrToken, 1, 20)).value.items[0]?.id);
    if (!id) throw notFound("Playlist");
    return build([
      { key: "reco", title: "Related Playlists", call: CALLS.recoPlaylist, params: { listid: id } },
      {
        key: "trending",
        title: "Currently Trending Playlists",
        call: CALLS.trending,
        params: { entity_type: "playlist", entity_language: lang },
      },
    ]);
  });

export const songRelated = (id: string): Promise<Cached<TSection[]>> =>
  cached(k("song", id), 6 * HOUR, async () => {
    const s = (await getSongs([id])).value[0];
    if (!s) throw notFound("Song");
    const primary = s.artists.filter((a) => !a.role || a.role.includes("primary")).map((a) => a.id);
    // "You Might Like" uses the suggestions service (reco, falling back to a song radio station).
    const reco = await getSuggestions(s.id, MAX_ITEMS).then(
      (r) => r.value,
      () => [],
    );
    const lead: TSection[] = reco.length ? [{ key: "reco", title: "You Might Like", position: 0, items: reco }] : [];
    const mods: Mod[] = [];
    if (primary.length)
      mods.push({
        key: "sameArtists",
        title: "Top Songs By Same Artists",
        call: CALLS.artistOtherTopSongs,
        params: { artist_ids: primary.slice(0, 5).join(","), song_id: s.id, language: s.language },
      });
    if (s.language)
      mods.push({
        key: "trending",
        title: "Currently Trending Songs",
        call: CALLS.trending,
        params: { entity_type: "song", entity_language: s.language },
      });
    const rows = await build(mods, artistsSection(s.artists));
    return [...lead, ...rows].map((x, n) => ({ ...x, position: n + 1 }));
  });
