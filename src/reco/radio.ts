import type { SupabaseClient } from "@supabase/supabase-js";
import type { TImage, TSong } from "../schemas/index.js";
import { createQueueStation, stationSongs } from "../services/radio.js";
import { loadTaste } from "./engine.js";
import { primaryArtists, SongIndex, type Taste, topSongs } from "./taste.js";

/**
 * Personal radio: endless stations seeded from the listener's own taste, and a filter that
 * makes every station (personal, mood or artist) learn from skips and "hide" while it plays.
 */

export type RadioMode = "mine" | "discovery" | "station";
export type PersonalStation = {
  id: "mine" | "discovery";
  title: string;
  subtitle: string;
  covers: TImage[];
};
export type ArtistStation = { id: string; name: string; image: TImage };
export type MyRadio = { coldStart: boolean; stations: PersonalStation[]; artists: ArtistStation[]; languages: string[] };

const covers = (songs: TSong[], n = 4): TImage[] => {
  const seen = new Set<string>();
  const out: TImage[] = [];
  for (const s of songs) {
    const key = s.album?.id || s.image.large;
    if (!s.image.large || seen.has(key)) continue;
    seen.add(key);
    out.push(s.image);
    if (out.length === n) break;
  }
  return out;
};
const names = (list: string[]) => (list.length > 2 ? `${list.slice(0, 2).join(", ")} and more` : list.join(" and "));

export function myRadio(taste: Taste): MyRadio {
  const artists = taste.artists
    .filter((a) => a.image?.large && a.name && !taste.blockedArtists.has(a.id))
    .slice(0, 8)
    .map((a) => ({ id: a.id, name: a.name, image: a.image as TImage }));
  if (taste.positiveSongs < 3) return { coldStart: true, stations: [], artists, languages: taste.languages };
  const top = topSongs(taste, 12).map((t) => t.song);
  const now = topSongs(taste, 12, "short").map((t) => t.song);
  const lead = taste.artists.slice(0, 3).map((a) => a.name);
  return {
    coldStart: false,
    artists,
    languages: taste.languages,
    stations: [
      {
        id: "mine",
        title: "My Radio",
        subtitle: lead.length ? `${names(lead)}, and songs like theirs` : "Your favourites and more like them",
        covers: covers(top),
      },
      {
        id: "discovery",
        title: "Discovery Radio",
        subtitle: "Your taste, only songs you haven't played",
        covers: covers([...now].reverse()),
      },
    ],
  };
}

/** Seeds for a personal station: a fresh, weighted sample of what the listener loves. */
export function seedsFor(taste: Taste, mode: "mine" | "discovery", rand: () => number = Math.random): string[] {
  const pool = topSongs(taste, 40, mode === "discovery" ? "short" : "blend");
  const picked = pool
    .map((t, i) => ({ t, k: rand() * (1 + i / 8) }))
    .sort((a, b) => a.k - b.k)
    .slice(0, 12)
    .map((x) => x.t.song.id);
  return picked;
}

export type FilterOpts = { mode: RadioMode; exclude: string[]; sessionSkips: string[]; sessionSongs?: TSong[] };

/**
 * Which songs a station may play next. Drops hidden songs and artists, songs the listener keeps
 * skipping, songs already queued, artists skipped twice in this session, and (Discovery) anything
 * they have heard before.
 */
export function stationFilter(taste: Taste, opts: FilterOpts): (s: TSong) => boolean {
  const queued = new Set(opts.exclude);
  const queuedIdx = new SongIndex();
  for (const id of opts.exclude) {
    const t = taste.songs.get(id);
    if (t) queuedIdx.add(t.song);
  }
  for (const s of opts.sessionSongs ?? []) queuedIdx.add(s);
  const skippedNow = new Set(opts.sessionSkips);
  const artistSkips = new Map<string, number>();
  for (const id of opts.sessionSkips) {
    const t = taste.songs.get(id);
    const song = t?.song ?? opts.sessionSongs?.find((s) => s.id === id);
    if (!song) continue;
    for (const a of primaryArtists(song)) artistSkips.set(a.id, (artistSkips.get(a.id) ?? 0) + 1);
  }
  return (s) => {
    if (queued.has(s.id) || skippedNow.has(s.id) || queuedIdx.has(s)) return false;
    if (taste.blockedSongs.has(s.id) || taste.skipped.has(s)) return false;
    const artists = primaryArtists(s);
    if (artists.some((a) => taste.blockedArtists.has(a.id) || (artistSkips.get(a.id) ?? 0) >= 2)) return false;
    const t = taste.songs.get(s.id);
    if (t && t.skips > 0 && t.affinity <= 0 && !t.liked) return false;
    if (opts.mode === "discovery" && taste.known.has(s)) return false;
    return true;
  };
}

/** Keep one copy of each song (by id and by title + artist) and stop at `limit`. */
function take(songs: TSong[], ok: (s: TSong) => boolean, limit: number, into: TSong[] = []): TSong[] {
  const idx = new SongIndex();
  for (const s of into) idx.add(s);
  for (const s of songs) {
    if (into.length >= limit) break;
    if (idx.has(s) || !ok(s)) continue;
    idx.add(s);
    into.push(s);
  }
  return into;
}

/** Next songs of a station, filtered by taste; asks JioSaavn again when the filter leaves too few. */
export async function nextSongs(
  sb: SupabaseClient,
  stationId: string,
  opts: Omit<FilterOpts, "sessionSongs"> & { limit: number; sessionSongs?: TSong[] },
  now = Date.now(),
): Promise<TSong[]> {
  const taste = await loadTaste(sb, now);
  return fill(taste, stationId, opts);
}

async function fill(taste: Taste, stationId: string, opts: FilterOpts & { limit: number }): Promise<TSong[]> {
  const ok = stationFilter(taste, opts);
  const out: TSong[] = [];
  let tries = 0;
  let lastFirst = "";
  while (out.length < opts.limit && tries < 3) {
    tries++;
    const batch = await stationSongs(stationId, 30, 1).catch(() => [] as TSong[]);
    if (!batch.length || batch[0]?.id === lastFirst) break;
    lastFirst = batch[0]?.id ?? "";
    take(batch, ok, opts.limit, out);
  }
  return out;
}

/** Start My Radio or Discovery Radio. */
export async function startPersonal(
  sb: SupabaseClient,
  mode: "mine" | "discovery",
  limit = 20,
  now = Date.now(),
): Promise<{ stationId: string; songs: TSong[] } | null> {
  const taste = await loadTaste(sb, now);
  const seeds = seedsFor(taste, mode);
  const stationId = await createQueueStation(seeds, taste.languages).catch(() => null);
  if (!stationId) return null;
  // My Radio opens on a favourite so it feels like "yours" from the first second.
  const first = mode === "mine" ? topSongs(taste, 10, "short").map((t) => t.song) : [];
  const opener = first.length ? [first[Math.floor(Math.random() * first.length)] as TSong] : [];
  const songs = await fill(taste, stationId, { mode, exclude: opener.map((s) => s.id), sessionSkips: [], limit: limit - opener.length });
  // My Radio may replay favourites; Discovery never does (the filter already removed them).
  return { stationId, songs: [...opener, ...songs] };
}
