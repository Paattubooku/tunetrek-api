// Matching songs from another service (Apple Music) to JioSaavn songs. Pure functions: the route
// fetches candidates with searchSongs and asks `best` which one (if any) is the same recording.

export type ForeignSong = { title: string; artist: string; album: string; durationSec: number | null };
export type Candidate = { title: string; artists: string[]; album: string | null; durationSec: number | null };

/** Lower-case, strip accents, "(From ...)", "[...]", "feat. ...", " - Remastered" and punctuation. */
export function cleanTitle(s: string): string {
  return basic(
    s
      .replace(/\s*[([].*?[)\]]/g, " ")
      .replace(/\s+-\s+.*$/, " ")
      .replace(/\b(feat|ft|featuring)\.?\s.*$/i, " "),
  );
}

function basic(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** "A, B & C feat. D" → ["a", "b", "c", "d"]. */
export function splitArtists(s: string): string[] {
  return s
    .split(/\s*(?:,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\/)\s*/i)
    .map(basic)
    .filter(Boolean);
}

const tokens = (s: string) => new Set(s.split(" ").filter(Boolean));

/** Share of words in common (Dice coefficient), 0..1. */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const x = tokens(a);
  const y = tokens(b);
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return (2 * common) / (x.size + y.size);
}

const VARIANT = /\b(karaoke|instrumental|remix|reprise|lo-?fi|slowed|reverb|8d|cover|unplugged|acoustic|live|sped up|version)\b/i;

/** How well a candidate matches, 0..1, or -1 if the title alone rules it out. */
export function score(song: ForeignSong, c: Candidate): number {
  const t = similarity(cleanTitle(song.title), cleanTitle(c.title));
  if (t < 0.5) return -1;
  const mine = splitArtists(song.artist);
  const theirs = c.artists.flatMap(splitArtists);
  const artist = mine.length && theirs.length ? Math.max(...mine.map((m) => Math.max(...theirs.map((n) => similarity(m, n))))) : 0;
  const album = song.album && c.album ? similarity(cleanTitle(song.album), cleanTitle(c.album)) : 0;
  // With no artist to compare (the song had none), the title carries that weight too.
  let s = (mine.length ? 0.6 * t + 0.3 * artist : 0.9 * t) + 0.1 * album;
  // A known artist that shares nothing with the candidate's is almost always a cover.
  if (mine.length && theirs.length && artist < 0.3) s -= 0.25;
  // Karaoke, instrumental, remix, lofi, cover… only when the original title says so too.
  const variant = (x: string) => VARIANT.test(x);
  if (variant(c.title) && !variant(song.title)) s -= 0.3;
  if (song.durationSec && c.durationSec) {
    const gap = Math.abs(song.durationSec - c.durationSec);
    if (gap <= 4) s += 0.1;
    else if (gap > 30) s -= 0.25;
  }
  return s;
}

/** Index of the best candidate, or -1 if none is convincing. */
export function best(song: ForeignSong, candidates: Candidate[]): number {
  let at = -1;
  let top = 0.62;
  candidates.forEach((c, i) => {
    const s = score(song, c);
    if (s > top) {
      top = s;
      at = i;
    }
  });
  return at;
}

/** Search text for a song: its clean title and first artist. */
export const query = (s: ForeignSong): string => `${cleanTitle(s.title)} ${splitArtists(s.artist)[0] ?? ""}`.trim().slice(0, 100);

/** Separator between fields in one line of the Shortcut's upload. */
export const SEP = "|||";

/**
 * Parse the Shortcut's upload: one song per line, "title ||| artist ||| album ||| duration".
 * Duration may be seconds ("245", "245.3") or "m:ss". Blank and title-less lines are skipped.
 */
export function parseLines(text: string, max: number): ForeignSong[] {
  const out: ForeignSong[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (out.length >= max) break;
    const [title = "", artist = "", album = "", dur = ""] = raw.split(SEP).map((p) => p.trim().slice(0, 200));
    if (!title) continue;
    out.push({ title, artist, album, durationSec: parseDuration(dur) });
  }
  return out;
}

export function parseDuration(s: string): number | null {
  const v = s.trim().replace(",", ".");
  if (!v) return null;
  const m = v.match(/^(?:(\d+):)?(\d+):(\d{2})(?:\.\d+)?$/);
  if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n > 0 && n < 36000 ? Math.round(n) : null;
}
