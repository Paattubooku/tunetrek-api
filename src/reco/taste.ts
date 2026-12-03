import type { TArtistRef, TSong } from "../schemas/index.js";

/**
 * Pure taste model. Everything here is deterministic and unit-tested; the engine feeds it
 * rows from the database and songs from JioSaavn.
 */

export const SHORT_HALF_LIFE_DAYS = 14;
export const LONG_HALF_LIFE_DAYS = 120;
const DAY = 86_400_000;

export type StatRow = {
  song_id: string;
  item: unknown;
  plays: number;
  completes: number;
  skips: number;
  short_score: number;
  long_score: number;
  last_event_at: string;
};
export type SnapRow = { id: string; item: unknown; at?: string };
export type TasteInput = {
  stats: StatRow[];
  likedSongs: SnapRow[];
  likedArtists: SnapRow[];
  playlistSongs: SnapRow[];
  recent: SnapRow[];
  blocked: { item_type: string; item_id: string }[];
  languages: string[];
  now: number;
};

export type SongTaste = {
  song: TSong;
  affinity: number;
  short: number;
  plays: number;
  skips: number;
  liked: boolean;
  lastAt: number;
};
export type ArtistTaste = { id: string; name: string; image?: TArtistRef["image"]; affinity: number; short: number; songs: number };

export type Taste = {
  songs: Map<string, SongTaste>;
  artists: ArtistTaste[];
  artistScore: Map<string, number>;
  languages: string[];
  known: SongIndex;
  recent: SongIndex;
  skipped: SongIndex;
  blockedSongs: Set<string>;
  blockedArtists: Set<string>;
  positiveSongs: number;
};

export const decay = (score: number, lastAt: number, now: number, halfLifeDays: number) =>
  score * 0.5 ** (Math.max(0, now - lastAt) / (halfLifeDays * DAY));

/** A snapshot is trusted only if it has the fields recommendations need. */
export function asSong(v: unknown): TSong | null {
  const s = v as Partial<TSong> | null;
  if (!s || typeof s.id !== "string" || typeof s.title !== "string" || !Array.isArray(s.artists)) return null;
  return {
    language: "",
    year: null,
    durationSec: null,
    explicit: false,
    album: null,
    subtitle: "",
    permaUrl: "",
    image: { small: "", medium: "", large: "" },
    ...s,
    type: "song",
  } as TSong;
}

/** Title without "(From …)", "(The … of Love)", "[Tamil]", "feat." and punctuation. */
export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/&quot;/g, '"')
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\b(from|feat|ft)\b.*$/, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Same song, different upload ("Rowdy Baby" vs "Rowdy Baby (From "Maari 2")"). */
export function songKey(s: Pick<TSong, "title" | "artists">): string {
  return `${titleKey(s.title)}|${primaryArtists(s)[0]?.id ?? ""}`;
}

/**
 * Recognises a song across uploads: same id, or the same title with at least one artist
 * in common (uploads list artists in different orders, so a single "lead" is not enough).
 */
export class SongIndex {
  private ids = new Set<string>();
  private byTitle = new Map<string, Set<string>[]>();
  add(s: Pick<TSong, "id" | "title" | "artists">) {
    this.ids.add(s.id);
    const t = titleKey(s.title);
    if (!t) return this;
    const list = this.byTitle.get(t) ?? [];
    list.push(new Set(s.artists.map((a) => a.id).filter(Boolean)));
    this.byTitle.set(t, list);
    return this;
  }
  has(s: Pick<TSong, "id" | "title" | "artists">): boolean {
    if (this.ids.has(s.id)) return true;
    const list = this.byTitle.get(titleKey(s.title));
    if (!list) return false;
    const mine = s.artists.map((a) => a.id);
    return list.some((set) => !set.size || !mine.length || mine.some((id) => set.has(id)));
  }
  hasId(id: string) {
    return this.ids.has(id);
  }
  get size() {
    return this.ids.size;
  }
}

export function primaryArtists(s: Pick<TSong, "artists">): TArtistRef[] {
  const p = s.artists.filter((a) => !a.role || /primary|singer|music/.test(a.role));
  return (p.length ? p : s.artists).slice(0, 3);
}

export function buildTaste(input: TasteInput): Taste {
  const { now } = input;
  const songs = new Map<string, SongTaste>();
  const touch = (song: TSong, lastAt: number): SongTaste => {
    let t = songs.get(song.id);
    if (!t) {
      t = { song, affinity: 0, short: 0, plays: 0, skips: 0, liked: false, lastAt };
      songs.set(song.id, t);
    }
    t.lastAt = Math.max(t.lastAt, lastAt);
    return t;
  };

  for (const r of input.stats) {
    const song = asSong(r.item);
    if (!song) continue;
    const at = Date.parse(r.last_event_at) || now;
    const t = touch(song, at);
    t.short = decay(r.short_score, at, now, SHORT_HALF_LIFE_DAYS);
    t.affinity += t.short + 0.5 * decay(r.long_score, at, now, LONG_HALF_LIFE_DAYS);
    t.plays = r.plays;
    t.skips = r.skips;
  }
  for (const r of input.likedSongs) {
    const song = asSong(r.item);
    if (!song) continue;
    const t = touch(song, Date.parse(r.at ?? "") || now);
    t.liked = true;
    t.affinity += 2.5;
  }
  for (const r of input.playlistSongs) {
    const song = asSong(r.item);
    if (song) touch(song, now - 30 * DAY).affinity += 1.2;
  }
  // Plays recorded before listening signals existed: a small, recency-weighted nudge.
  for (const r of input.recent) {
    const song = asSong(r.item);
    if (!song) continue;
    const at = Date.parse(r.at ?? "") || now;
    const t = touch(song, at);
    if (!t.plays) t.affinity += decay(0.6, at, now, SHORT_HALF_LIFE_DAYS);
  }

  const blockedSongs = new Set(input.blocked.filter((b) => b.item_type === "song").map((b) => b.item_id));
  const blockedArtists = new Set(input.blocked.filter((b) => b.item_type === "artist").map((b) => b.item_id));

  const artists = new Map<string, ArtistTaste>();
  const langWeight = new Map<string, number>();
  for (const t of songs.values()) {
    if (t.affinity <= 0) continue;
    const lead = primaryArtists(t.song);
    lead.forEach((a, i) => {
      if (!a.id || blockedArtists.has(a.id)) return;
      const share = i === 0 ? 1 : 0.5;
      const cur = artists.get(a.id) ?? { id: a.id, name: a.name, image: a.image, affinity: 0, short: 0, songs: 0 };
      cur.affinity += t.affinity * share;
      cur.short += Math.max(0, t.short) * share;
      cur.songs += 1;
      if (!cur.image && a.image) cur.image = a.image;
      artists.set(a.id, cur);
    });
    if (t.song.language) langWeight.set(t.song.language, (langWeight.get(t.song.language) ?? 0) + t.affinity);
  }
  for (const r of input.likedArtists) {
    const a = r.item as { id?: string; name?: string; title?: string; image?: TArtistRef["image"] } | null;
    const id = a?.id ?? r.id;
    if (!id || blockedArtists.has(id)) continue;
    const cur = artists.get(id) ?? { id, name: a?.name ?? a?.title ?? "", image: a?.image, affinity: 0, short: 0, songs: 0 };
    cur.affinity += 3;
    artists.set(id, cur);
  }
  const ranked = [...artists.values()].sort((a, b) => b.affinity - a.affinity);
  const top = ranked[0]?.affinity ?? 1;
  const artistScore = new Map(ranked.map((a) => [a.id, Math.min(1, a.affinity / top)]));

  // Languages: what the user picked, otherwise what they actually listen to (90% of weight).
  let languages = input.languages.map((l) => l.toLowerCase()).filter(Boolean);
  if (!languages.length) {
    const total = [...langWeight.values()].reduce((a, b) => a + b, 0);
    let acc = 0;
    for (const [l, w] of [...langWeight.entries()].sort((a, b) => b[1] - a[1])) {
      if (acc >= 0.9 * total) break;
      languages.push(l);
      acc += w;
    }
    languages = languages.slice(0, 3);
  }

  const known = new SongIndex();
  const recent = new SongIndex();
  const skipped = new SongIndex();
  let positiveSongs = 0;
  for (const t of songs.values()) {
    known.add(t.song);
    if (now - t.lastAt < 2 * DAY) recent.add(t.song);
    if (t.skips >= 2 && t.skips > t.plays - t.skips && !t.liked) skipped.add(t.song);
    if (t.affinity > 0.4) positiveSongs++;
  }
  return {
    songs,
    artists: ranked,
    artistScore,
    languages,
    known,
    recent,
    skipped,
    blockedSongs,
    blockedArtists,
    positiveSongs,
  };
}

/** Songs the user likes most, best first. `window` "short" favours what they play right now. */
export function topSongs(taste: Taste, n: number, window: "short" | "blend" = "blend", filter?: (t: SongTaste) => boolean): SongTaste[] {
  const val = (t: SongTaste) => (window === "short" ? t.short * 2 + t.affinity * 0.25 : t.affinity);
  return [...taste.songs.values()]
    .filter((t) => t.affinity > 0.4 && !taste.blockedSongs.has(t.song.id) && (!filter || filter(t)))
    .sort((a, b) => val(b) - val(a))
    .slice(0, n);
}
