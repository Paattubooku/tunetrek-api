import type { TSong } from "../schemas/index.js";
import { primaryArtists, songKey, type Taste } from "./taste.js";

/**
 * Candidate pooling, scoring and diversification. Pure.
 *
 * Score = agreement (how many seeds/sources point at the song) + artist affinity
 *       + popularity + freshness, then hard filters (blocked, skipped, wrong language)
 *       and a mode that decides how familiar the result should be.
 */
export type Mode = "daily" | "discover" | "because" | "continue";
export type Candidate = { song: TSong; hits: number; sources: Set<string> };

export class Pool {
  private byKey = new Map<string, Candidate>();
  add(songs: TSong[], source: string, weight = 1) {
    for (const song of songs) {
      if (!song?.id) continue;
      const key = songKey(song);
      const c = this.byKey.get(key);
      if (c) {
        if (!c.sources.has(source)) c.hits += weight;
        c.sources.add(source);
      } else this.byKey.set(key, { song, hits: weight, sources: new Set([source]) });
    }
    return this;
  }
  get size() {
    return this.byKey.size;
  }
  all(): Candidate[] {
    return [...this.byKey.values()];
  }
}

export type RankOpts = { mode: Mode; size: number; perArtist: number; exclude?: Set<string>; year?: number };

const WEIGHTS: Record<Mode, { hits: number; artist: number; known: number; pop: number; fresh: number }> = {
  daily: { hits: 1, artist: 1.6, known: 0.8, pop: 0.4, fresh: 0.2 },
  discover: { hits: 1.4, artist: 0.5, known: 0, pop: 0.5, fresh: 0.4 },
  because: { hits: 1.2, artist: 0.8, known: -0.4, pop: 0.4, fresh: 0.2 },
  continue: { hits: 1.2, artist: 1, known: -0.2, pop: 0.4, fresh: 0.2 },
};

export function scoreCandidate(c: Candidate, taste: Taste, mode: Mode, year: number): number {
  const w = WEIGHTS[mode];
  const s = c.song;
  const artists = primaryArtists(s);
  const artist = Math.max(0, ...artists.map((a) => taste.artistScore.get(a.id) ?? 0));
  const known = taste.knownKeys.has(songKey(s)) || taste.knownKeys.has(s.id);
  const pop = Math.min(1, Math.log10((s.playCount ?? 0) + 1) / 8);
  const fresh = s.year && s.year >= year - 1 ? 1 : 0;
  let score = w.hits * Math.log2(1 + c.hits) + w.artist * artist + w.pop * pop + w.fresh * fresh;
  if (known) score += w.known * (1 + Math.min(1, Math.max(0, taste.songs.get(s.id)?.affinity ?? 0) / 4));
  // Discovery leans away from the artists the user already plays most.
  if (mode === "discover" && artist > 0.6) score -= 0.6 * artist;
  return score;
}

/** Hard filters shared by every mode. */
export function allowed(s: TSong, taste: Taste, opts: RankOpts, strictLang: boolean): boolean {
  const key = songKey(s);
  if (taste.blockedSongs.has(s.id) || taste.skippedKeys.has(key) || taste.skippedKeys.has(s.id)) return false;
  if (primaryArtists(s).some((a) => taste.blockedArtists.has(a.id))) return false;
  if (opts.exclude?.has(s.id) || opts.exclude?.has(key)) return false;
  if (strictLang && taste.languages.length && s.language && !taste.languages.includes(s.language.toLowerCase())) return false;
  const known = taste.knownKeys.has(key) || taste.knownKeys.has(s.id);
  if (opts.mode === "discover" && known) return false;
  if (opts.mode !== "daily" && (taste.recentKeys.has(key) || taste.recentKeys.has(s.id))) return false;
  return true;
}

export function rank(cands: Candidate[], taste: Taste, opts: RankOpts): TSong[] {
  const year = opts.year ?? new Date().getFullYear();
  let pool = cands.filter((c) => allowed(c.song, taste, opts, true));
  // If the language filter leaves too little, relax it rather than return a near-empty mix.
  if (pool.length < Math.min(opts.size, 8)) pool = cands.filter((c) => allowed(c.song, taste, opts, false));
  const scored = pool
    .map((c) => ({ c, s: scoreCandidate(c, taste, opts.mode, year) }))
    .sort((a, b) => b.s - a.s || a.c.song.id.localeCompare(b.c.song.id));

  // Daily mixes blend familiar and new, roughly 50/50, like Spotify's.
  const isKnown = (s: TSong) => taste.knownKeys.has(songKey(s)) || taste.knownKeys.has(s.id);
  const maxKnown = opts.mode === "daily" ? Math.ceil(opts.size * 0.55) : opts.mode === "discover" ? 0 : Math.ceil(opts.size * 0.3);

  const perArtist = new Map<string, number>();
  const picked: TSong[] = [];
  const taken = new Set<string>();
  let knownCount = 0;
  const pass = (cap: number) => {
    for (const { c } of scored) {
      if (picked.length >= opts.size) break;
      if (taken.has(c.song.id)) continue;
      const lead = primaryArtists(c.song)[0]?.id ?? "";
      if ((perArtist.get(lead) ?? 0) >= cap) continue;
      const k = isKnown(c.song);
      if (k && knownCount >= maxKnown) continue;
      picked.push(c.song);
      taken.add(c.song.id);
      perArtist.set(lead, (perArtist.get(lead) ?? 0) + 1);
      if (k) knownCount++;
    }
  };
  pass(opts.perArtist);
  // A fan of one or two artists would otherwise get a near-empty mix: fill up with a looser cap.
  // Discovery keeps its strict cap, variety is the point there.
  if (opts.mode !== "discover" && picked.length < opts.size / 2) pass(opts.perArtist * 3);
  return spread(picked);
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
