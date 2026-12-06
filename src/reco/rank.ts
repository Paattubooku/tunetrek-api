import type { TSong } from "../schemas/index.js";
import { primaryArtists, SongIndex, type Taste, titleKey } from "./taste.js";

/**
 * Candidate pooling, scoring and diversification. Pure.
 *
 * Score = agreement (how many seeds/sources point at the song) + artist affinity
 *       + focus (the mix's own artists) + popularity + freshness, then hard filters
 *       (blocked, skipped, wrong language, already used) and a mode that decides how
 *       familiar the result is.
 */
export type Mode = "daily" | "discover" | "because" | "continue";
export type Candidate = { song: TSong; hits: number; sources: Set<string> };

export class Pool {
  private list: Candidate[] = [];
  private byTitle = new Map<string, Candidate[]>();
  /** Same song from another upload: same title and a shared artist. */
  private find(song: TSong): Candidate | undefined {
    const ids = new Set(song.artists.map((a) => a.id));
    return this.byTitle.get(titleKey(song.title))?.find((c) => c.song.id === song.id || c.song.artists.some((a) => ids.has(a.id)));
  }
  add(songs: TSong[], source: string, weight = 1) {
    for (const song of songs) {
      if (!song?.id) continue;
      const c = this.find(song);
      if (c) {
        if (!c.sources.has(source)) c.hits += weight;
        c.sources.add(source);
        continue;
      }
      const fresh = { song, hits: weight, sources: new Set([source]) };
      this.list.push(fresh);
      const k = titleKey(song.title);
      this.byTitle.set(k, [...(this.byTitle.get(k) ?? []), fresh]);
    }
    return this;
  }
  get size() {
    return this.list.length;
  }
  all(): Candidate[] {
    return [...this.list];
  }
}

export type RankOpts = {
  mode: Mode;
  size: number;
  /** Most songs any one artist may have in the result. */
  perArtist: number;
  /** Most songs from any one album (unset: no limit). */
  perAlbum?: number;
  /** Song ids never to return (e.g. what is already queued). */
  excludeIds?: Set<string>;
  /** Songs never to return, matched across uploads (e.g. songs used by earlier mixes). */
  exclude?: SongIndex;
  /** The mix's own artists: boosted, and allowed twice the per-artist cap. */
  focus?: Set<string>;
  year?: number;
};

const WEIGHTS: Record<Mode, { hits: number; artist: number; known: number; pop: number; fresh: number; focus: number }> = {
  daily: { hits: 1, artist: 1.2, known: 0.8, pop: 0.4, fresh: 0.2, focus: 1.2 },
  discover: { hits: 1.4, artist: 0.5, known: 0, pop: 0.5, fresh: 0.4, focus: 0 },
  because: { hits: 1.2, artist: 0.8, known: -0.4, pop: 0.4, fresh: 0.2, focus: 0 },
  continue: { hits: 1.2, artist: 1, known: -0.2, pop: 0.4, fresh: 0.2, focus: 0 },
};

export function scoreCandidate(c: Candidate, taste: Taste, mode: Mode, year: number, focus?: Set<string>): number {
  const w = WEIGHTS[mode];
  const s = c.song;
  const artists = primaryArtists(s);
  const artist = Math.max(0, ...artists.map((a) => taste.artistScore.get(a.id) ?? 0));
  const known = taste.known.has(s);
  const pop = Math.min(1, Math.log10((s.playCount ?? 0) + 1) / 8);
  const fresh = s.year && s.year >= year - 1 ? 1 : 0;
  let score = w.hits * Math.log2(1 + c.hits) + w.artist * artist + w.pop * pop + w.fresh * fresh;
  if (focus && artists.some((a) => focus.has(a.id))) score += w.focus;
  if (known) score += w.known * (1 + Math.min(1, Math.max(0, taste.songs.get(s.id)?.affinity ?? 0) / 4));
  // Discovery leans away from the artists the user already plays most.
  if (mode === "discover" && artist > 0.6) score -= 0.6 * artist;
  return score;
}

/** Hard filters shared by every mode. */
export function allowed(s: TSong, taste: Taste, opts: RankOpts, strictLang: boolean): boolean {
  if (taste.blockedSongs.has(s.id) || taste.skipped.has(s)) return false;
  if (primaryArtists(s).some((a) => taste.blockedArtists.has(a.id))) return false;
  if (opts.excludeIds?.has(s.id) || opts.exclude?.has(s)) return false;
  if (strictLang && taste.languages.length && s.language && !taste.languages.includes(s.language.toLowerCase())) return false;
  if (opts.mode === "discover" && taste.known.has(s)) return false;
  // A Daily Mix replays only familiar songs from its own artists, so each mix keeps its identity.
  if (opts.mode === "daily" && opts.focus && taste.known.has(s) && !primaryArtists(s).some((a) => opts.focus?.has(a.id))) return false;
  if (opts.mode !== "daily" && taste.recent.has(s)) return false;
  return true;
}

export function rank(cands: Candidate[], taste: Taste, opts: RankOpts): TSong[] {
  const year = opts.year ?? new Date().getFullYear();
  let pool = cands.filter((c) => allowed(c.song, taste, opts, true));
  // If the language filter leaves too little, relax it rather than return a near-empty mix.
  if (pool.length < Math.min(opts.size, 8)) pool = cands.filter((c) => allowed(c.song, taste, opts, false));
  const scored = pool
    .map((c) => ({ c, s: scoreCandidate(c, taste, opts.mode, year, opts.focus) }))
    .sort((a, b) => b.s - a.s || a.c.song.id.localeCompare(b.c.song.id));

  // Daily mixes blend familiar and new, roughly 50/50, like Spotify's.
  const isKnown = (s: TSong) => taste.known.has(s);
  const maxKnown = opts.mode === "daily" ? Math.ceil(opts.size * 0.5) : opts.mode === "discover" ? 0 : Math.ceil(opts.size * 0.3);

  // Every listed main artist counts towards the cap, so "X & Anirudh" songs can't flood a list.
  const perArtist = new Map<string, number>();
  const perAlbum = new Map<string, number>();
  const albumOf = (s: TSong) => s.album?.id || "";
  const capFor = (id: string, cap: number) => (opts.focus?.has(id) ? cap * 2 : cap);
  const picked: TSong[] = [];
  const taken = new SongIndex();
  let knownCount = 0;
  const pass = (cap: number) => {
    for (const { c } of scored) {
      if (picked.length >= opts.size) break;
      if (taken.has(c.song)) continue;
      const ids = primaryArtists(c.song).map((a) => a.id);
      if (ids.some((id) => (perArtist.get(id) ?? 0) >= capFor(id, cap))) continue;
      const album = albumOf(c.song);
      if (opts.perAlbum && album && (perAlbum.get(album) ?? 0) >= opts.perAlbum) continue;
      const k = isKnown(c.song);
      if (k && knownCount >= maxKnown) continue;
      picked.push(c.song);
      taken.add(c.song);
      for (const id of ids) perArtist.set(id, (perArtist.get(id) ?? 0) + 1);
      if (album) perAlbum.set(album, (perAlbum.get(album) ?? 0) + 1);
      if (k) knownCount++;
    }
  };
  pass(opts.perArtist);
  // A fan of one or two artists would otherwise get a near-empty mix: fill up with a looser cap.
  // Discovery keeps its strict cap, variety is the point there.
  if (opts.mode !== "discover" && picked.length < opts.size / 2) pass(opts.perArtist * 3);
  const ordered =
    opts.mode === "daily"
      ? interleave(
          picked.filter(isKnown),
          picked.filter((s) => !isKnown(s)),
        )
      : picked;
  return spread(ordered);
}

/** Familiar and new songs take turns, best of each first. */
export function interleave(a: TSong[], b: TSong[]): TSong[] {
  const out: TSong[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i] as TSong);
    if (b[i]) out.push(b[i] as TSong);
  }
  return out;
}

/** Reorder so the same artist never plays twice in a row when it can be avoided. */
export function spread(songs: TSong[]): TSong[] {
  const out: TSong[] = [];
  const rest = [...songs];
  while (rest.length) {
    const last = out.length ? primaryArtists(out[out.length - 1] as TSong)[0]?.id : undefined;
    const i = rest.findIndex((s) => primaryArtists(s)[0]?.id !== last);
    out.push(...rest.splice(Math.max(i, 0), 1));
  }
  return out;
}
