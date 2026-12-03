import type { SupabaseClient } from "@supabase/supabase-js";
import pLimit from "p-limit";
import type { TArtist, TCard, TImage, TSection, TSong } from "../schemas/index.js";
import { getArtist, getSuggestions } from "../services/catalog.js";
import { HttpError } from "../services/errors.js";
import { queueRadio } from "../services/radio.js";
import { type Cluster, type ClusterArtist, clusterArtists } from "./clusters.js";
import { Pool, rank } from "./rank.js";
import { buildTaste, primaryArtists, SongIndex, type Taste, topSongs } from "./taste.js";

/**
 * The recommendation engine: loads the user's signals, pulls candidates from JioSaavn
 * (multi-seed queue radio, artists' top songs, similar artists, song radio), ranks them
 * with the pure taste model, and stores the result per period so mixes stay stable
 * (Daily Mixes per day, Discover Weekly per week, "Because you listened" per 6 hours).
 */

export type Mix = {
  id: string;
  kind: "daily" | "discover" | "repeat";
  title: string;
  subtitle: string;
  description: string;
  image: TImage;
  covers: TImage[];
  songs: TSong[];
  updatedAt: string;
};
export type MixSummary = Omit<Mix, "songs"> & { songCount: number };
export type ForYou = { coldStart: boolean; mixes: Mix[]; sections: TSection[]; updatedAt: string };

const DAY = 86_400_000;
const IST = 330 * 60_000;
const io = pLimit(6);

/** India time: day "2026-12-04", week = that week's Monday, slot = 6-hour block. */
export function periods(now: number) {
  const d = new Date(now + IST);
  const day = d.toISOString().slice(0, 10);
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
  return { day, week: monday.toISOString().slice(0, 10), slot: `${day}-${Math.floor(d.getUTCHours() / 6)}` };
}

const fail = (error: { message: string } | null, what: string) => {
  if (error) throw new HttpError(502, `${what}: ${error.message}`, "Bad Gateway");
};

export async function loadTaste(sb: SupabaseClient, now = Date.now()): Promise<Taste> {
  const [stats, favs, pl, recent, blocked, prefs] = await Promise.all([
    sb
      .from("song_stats")
      .select("song_id,item,plays,completes,skips,short_score,long_score,last_event_at")
      .order("last_event_at", { ascending: false })
      .limit(500),
    sb.from("favorites").select("item_id,item_type,item,created_at").in("item_type", ["song", "artist"]).limit(400),
    sb.from("user_playlist_items").select("song_id,item").limit(400),
    sb.from("recently_played").select("song_id,item,played_at").order("played_at", { ascending: false }).limit(100),
    sb.from("not_interested").select("item_type,item_id"),
    sb.from("preferences").select("languages").maybeSingle(),
  ]);
  fail(stats.error, "listening history");
  fail(favs.error, "favourites");
  const fav = favs.data ?? [];
  return buildTaste({
    stats: stats.data ?? [],
    likedSongs: fav.filter((f) => f.item_type === "song").map((f) => ({ id: f.item_id, item: f.item, at: f.created_at })),
    likedArtists: fav.filter((f) => f.item_type === "artist").map((f) => ({ id: f.item_id, item: f.item, at: f.created_at })),
    playlistSongs: (pl.data ?? []).map((r) => ({ id: r.song_id, item: r.item })),
    recent: (recent.data ?? []).map((r) => ({ id: r.song_id, item: r.item, at: r.played_at })),
    blocked: blocked.data ?? [],
    languages: (prefs.data?.languages as string[] | undefined) ?? [],
    now,
  });
}

const artistInfo = (id: string): Promise<TArtist | null> => io(() => getArtist(id).then((r) => r.value)).catch(() => null);
const radio = (ids: string[], langs: string[], k = 40): Promise<TSong[]> => io(() => queueRadio(ids, langs, k)).catch(() => []);

const names = (list: { name: string }[], n = 3) => {
  const ns = list.slice(0, n).map((a) => a.name);
  return ns.length > 2 ? `${ns.slice(0, -1).join(", ")} and more` : ns.join(" and ");
};
const covers = (songs: TSong[]) => {
  const seen = new Set<string>();
  const out: TImage[] = [];
  for (const s of songs) {
    if (!s.image?.medium || seen.has(s.image.medium)) continue;
    seen.add(s.image.medium);
    out.push(s.image);
    if (out.length === 4) break;
  }
  return out;
};

// ---------------- Daily Mixes ----------------

async function buildDaily(taste: Taste, now: number, avoid: TSong[] = []): Promise<Mix[]> {
  const top = taste.artists.slice(0, 12);
  const infos = await Promise.all(top.map((a) => artistInfo(a.id)));
  const langOf = (id: string, info: TArtist | null) => {
    const counts = new Map<string, number>();
    for (const t of taste.songs.values())
      if (t.affinity > 0 && t.song.language && primaryArtists(t.song).some((a) => a.id === id))
        counts.set(t.song.language, (counts.get(t.song.language) ?? 0) + t.affinity);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return best ?? info?.topSongs?.[0]?.language ?? "";
  };
  const cArtists: ClusterArtist[] = top.map((a, i) => {
    const info = infos[i] ?? null;
    return { ...a, image: a.image ?? info?.image, language: langOf(a.id, info), similar: (info?.similar ?? []).map((s) => s.id) };
  });
  const topIds = new Set(top.map((a) => a.id));
  const co: [string, string][] = [];
  for (const t of taste.songs.values()) {
    const ids = primaryArtists(t.song)
      .map((a) => a.id)
      .filter((id) => topIds.has(id));
    for (let i = 1; i < ids.length; i++) co.push([ids[0] as string, ids[i] as string]);
  }
  const maxMixes = Math.max(1, Math.min(6, Math.floor(taste.positiveSongs / 6)));
  const clusters = clusterArtists(cArtists, co, maxMixes);
  const infoById = new Map(top.map((a, i) => [a.id, infos[i] ?? null]));

  // Pools are fetched in parallel; ranking runs in order so a song lands in one mix only.
  const pools = await Promise.all(clusters.map((c) => dailyPool(c, taste, infoById)));
  // Discover Weekly's songs stay there: the daily mixes don't repeat them.
  const used = new SongIndex();
  for (const s of avoid) used.add(s);
  const mixes: Mix[] = [];
  for (const [i, c] of clusters.entries()) {
    const focus = new Set(c.artists.map((a) => a.id));
    const songs = rank((pools[i] as Pool).all(), taste, { mode: "daily", size: 30, perArtist: 3, focus, exclude: used });
    if (songs.length < 8) continue;
    for (const s of songs) used.add(s);
    const n = mixes.length + 1;
    const lead = mixArtists(songs, focus);
    mixes.push({
      id: `daily-${n}`,
      kind: "daily",
      title: `Daily Mix ${n}`,
      subtitle: names(lead),
      description: `${names(lead, 4)}. Songs you love and new ones like them. Updated every day.`,
      image: c.artists[0]?.image ?? (songs[0] as TSong).image,
      covers: covers(songs),
      songs,
      updatedAt: new Date(now).toISOString(),
    });
  }
  return mixes;
}

/** The artists a mix is really made of: the most frequent main artists, its own cluster first. */
export function mixArtists(songs: TSong[], focus: Set<string>): { id: string; name: string }[] {
  const count = new Map<string, { id: string; name: string; n: number }>();
  for (const s of songs)
    for (const a of primaryArtists(s)) {
      const c = count.get(a.id) ?? { id: a.id, name: a.name, n: 0 };
      c.n += focus.has(a.id) ? 1.5 : 1;
      count.set(a.id, c);
    }
  return [...count.values()].sort((a, b) => b.n - a.n);
}

async function dailyPool(c: Cluster, taste: Taste, infos: Map<string, TArtist | null>): Promise<Pool> {
  const ids = new Set(c.artists.map((a) => a.id));
  const seeds = topSongs(taste, 10, "blend", (t) => primaryArtists(t.song).some((a) => ids.has(a.id)));
  const langs = c.language ? [c.language] : taste.languages;
  const pool = new Pool();
  pool.add(
    seeds.map((t) => t.song),
    "seed",
  );
  const lead = c.artists.slice(0, 3);
  const similarIds = (infos.get(lead[0]?.id ?? "")?.similar ?? [])
    .map((s) => s.id)
    .filter((id) => !taste.artistScore.has(id) && !taste.blockedArtists.has(id))
    .slice(0, 2);
  const [radioSongs, similarInfos] = await Promise.all([
    radio(
      seeds.map((t) => t.song.id),
      langs,
    ),
    Promise.all(similarIds.map(artistInfo)),
  ]);
  pool.add(radioSongs, "radio");
  for (const a of lead) pool.add(infos.get(a.id)?.topSongs?.slice(0, 10) ?? [], `artist:${a.id}`, 0.6);
  for (const s of similarInfos) if (s) pool.add(s.topSongs?.slice(0, 5) ?? [], `similar:${s.id}`, 0.5);
  return pool;
}

// ---------------- Discover Weekly ----------------

async function buildDiscover(taste: Taste, now: number): Promise<Mix | null> {
  const seeds = topSongs(taste, 16, "blend");
  if (seeds.length < 4) return null;
  const a = seeds.filter((_, i) => i % 2 === 0).map((t) => t.song.id);
  const b = seeds.filter((_, i) => i % 2 === 1).map((t) => t.song.id);
  const pool = new Pool();
  const topArtists = taste.artists.slice(0, 5);
  const [r1, r2, infos] = await Promise.all([
    radio(a, taste.languages),
    radio(b, taste.languages),
    Promise.all(topArtists.map((x) => artistInfo(x.id))),
  ]);
  pool.add(r1, "radio-a").add(r2, "radio-b");
  const similar = [
    ...new Set(
      infos
        .flatMap((i) => i?.similar ?? [])
        .map((s) => s.id)
        .filter((id) => !taste.artistScore.has(id) && !taste.blockedArtists.has(id)),
    ),
  ].slice(0, 6);
  const sim = await Promise.all(similar.map(artistInfo));
  for (const s of sim) if (s) pool.add(s.topSongs?.slice(0, 6) ?? [], `similar:${s.id}`, 0.7);
  const songs = rank(pool.all(), taste, { mode: "discover", size: 30, perArtist: 2 });
  if (songs.length < 10) return null;
  return {
    id: "discover-weekly",
    kind: "discover",
    title: "Discover Weekly",
    subtitle: "New music picked for you",
    description: "Songs you haven't heard yet, picked from what you love. Fresh every Monday.",
    image: (songs[0] as TSong).image,
    covers: covers(songs),
    songs,
    updatedAt: new Date(now).toISOString(),
  };
}

// ---------------- On Repeat (no network) ----------------

export function buildOnRepeat(taste: Taste, now: number): Mix | null {
  const songs = topSongs(taste, 30, "short", (t) => t.short > 0.3 && (t.plays >= 2 || t.liked)).map((t) => t.song);
  if (songs.length < 8) return null;
  return {
    id: "on-repeat",
    kind: "repeat",
    title: "On Repeat",
    subtitle: "Songs you can't stop playing",
    description: "The songs you've played most lately.",
    image: (songs[0] as TSong).image,
    covers: covers(songs),
    songs,
    updatedAt: new Date(now).toISOString(),
  };
}

// ---------------- Because you listened to ----------------

async function buildBecause(taste: Taste, now: number): Promise<TSection[]> {
  const picks: TSong[] = [];
  const leads = new Set<string>();
  for (const t of topSongs(taste, 20, "short", (x) => now - x.lastAt < 7 * DAY && x.short > 0.4)) {
    const lead = primaryArtists(t.song)[0]?.id ?? "";
    if (leads.has(lead)) continue;
    leads.add(lead);
    picks.push(t.song);
    if (picks.length === 3) break;
  }
  const rows = await Promise.all(
    picks.map(async (seed) => {
      const sugg = await io(() => getSuggestions(seed.id, 30).then((r) => r.value)).catch(() => [] as TSong[]);
      const items = rank(new Pool().add(sugg, "song-radio").all(), taste, {
        mode: "because",
        size: 15,
        perArtist: 3,
        exclude: new SongIndex().add(seed),
      });
      return items.length >= 5
        ? ({ key: `because-${seed.id}`, title: `Because you listened to ${seed.title}`, position: 0, items } as TSection)
        : null;
    }),
  );
  return rows.filter((r): r is TSection => !!r);
}

function topArtistsSection(taste: Taste): TSection | null {
  const items: TCard[] = taste.artists
    .filter((a) => a.image && a.name)
    .slice(0, 10)
    .map((a) => ({ type: "artist", id: a.id, name: a.name, image: a.image as TImage, permaUrl: "" }));
  return items.length >= 3 ? { key: "top-artists", title: "Your top artists", position: 0, items } : null;
}

// ---------------- storage + entry points ----------------

type Stored<T> = { period: string; payload: T };

async function stored<T>(
  sb: SupabaseClient,
  userId: string,
  rows: Map<string, Stored<unknown>>,
  id: string,
  period: string,
  build: () => Promise<T>,
): Promise<T> {
  const have = rows.get(id);
  if (have && have.period === period) return have.payload as T;
  const payload = await build();
  await sb
    .from("reco_mixes")
    .upsert({ user_id: userId, mix_id: id, period, payload, created_at: new Date().toISOString() }, { onConflict: "user_id,mix_id" });
  return payload;
}

const visible = (taste: Taste) => (s: TSong) =>
  !taste.blockedSongs.has(s.id) && !primaryArtists(s).some((a) => taste.blockedArtists.has(a.id));

export async function forYou(sb: SupabaseClient, userId: string, now = Date.now()): Promise<ForYou> {
  const taste = await loadTaste(sb, now);
  const updatedAt = new Date(now).toISOString();
  const artistsRow = topArtistsSection(taste);
  if (taste.positiveSongs < 3) return { coldStart: true, mixes: [], sections: artistsRow ? [artistsRow] : [], updatedAt };

  const p = periods(now);
  const { data } = await sb.from("reco_mixes").select("mix_id,period,payload");
  const rows = new Map((data ?? []).map((r) => [r.mix_id as string, { period: r.period as string, payload: r.payload as unknown }]));
  const becauseP = stored(sb, userId, rows, "because", p.slot, () => buildBecause(taste, now)).catch(() => [] as TSection[]);
  const discover = await stored(sb, userId, rows, "discover", p.week, () => buildDiscover(taste, now)).catch(() => null);
  const daily = await stored(sb, userId, rows, "daily", p.day, () => buildDaily(taste, now, discover?.songs)).catch(() => [] as Mix[]);
  const because = await becauseP;
  const show = visible(taste);
  const repeat = buildOnRepeat(taste, now);
  const mixes = [...daily, ...(discover ? [discover] : []), ...(repeat ? [repeat] : [])]
    .map((m) => ({ ...m, songs: m.songs.filter(show) }))
    .filter((m) => m.songs.length);
  const sections = [
    ...because.map((s) => ({ ...s, items: (s.items as TSong[]).filter(show) })).filter((s) => s.items.length >= 5),
    ...(artistsRow ? [artistsRow] : []),
  ].map((s, i) => ({ ...s, position: i + 1 }));
  return { coldStart: false, mixes, sections, updatedAt };
}

export const summary = ({ songs, ...m }: Mix): MixSummary => ({ ...m, songCount: songs.length });

/** Autoplay: songs that continue from what was just playing, in the user's taste. */
export async function continueFrom(sb: SupabaseClient, seedIds: string[], exclude: string[], now = Date.now()): Promise<TSong[]> {
  const taste = await loadTaste(sb, now);
  let seeds = seedIds.slice(-8);
  if (!seeds.length) seeds = topSongs(taste, 8, "short").map((t) => t.song.id);
  const pool = new Pool().add(await radio(seeds, taste.languages, 40), "radio");
  if (pool.size < 10) {
    const more = topSongs(taste, 8, "short").map((t) => t.song.id);
    pool.add(await radio(more, taste.languages, 30), "radio-taste");
  }
  // Queued songs the user has history for are also matched across other uploads.
  const queued = new SongIndex();
  for (const id of exclude) {
    const t = taste.songs.get(id);
    if (t) queued.add(t.song);
  }
  return rank(pool.all(), taste, { mode: "continue", size: 20, perArtist: 2, excludeIds: new Set(exclude), exclude: queued });
}
