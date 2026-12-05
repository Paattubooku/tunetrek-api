import { describe, expect, it } from "vitest";
import { best, cleanTitle, parseDuration, parseLines, query, score, similarity, splitArtists } from "../../src/import/match.js";

const apple = (title: string, artist: string, album = "", durationSec: number | null = null) => ({ title, artist, album, durationSec });
const saavn = (title: string, artists: string[], album: string | null = null, durationSec: number | null = null) => ({
  title,
  artists,
  album,
  durationSec,
});

describe("cleanTitle", () => {
  it("drops brackets, 'From' clauses, feat. and dashes", () => {
    expect(cleanTitle('Rasathi Unna (From "Vaidehi Kaathirundhaal")')).toBe("rasathi unna");
    expect(cleanTitle("Kesariya [Lofi]")).toBe("kesariya");
    expect(cleanTitle("Song - Remastered 2011")).toBe("song");
    expect(cleanTitle("Love Me feat. Someone")).toBe("love me");
    expect(cleanTitle("Café Señorita")).toBe("cafe senorita");
  });
});

describe("splitArtists", () => {
  it("splits on commas, ampersands, and, feat", () => {
    expect(splitArtists("Ilaiyaraaja, P. Jayachandran & S. Janaki feat. Dev")).toEqual([
      "ilaiyaraaja",
      "p jayachandran",
      "s janaki",
      "dev",
    ]);
  });
});

describe("similarity", () => {
  it("is 1 for equal text and 0 for empty", () => {
    expect(similarity("a b", "a b")).toBe(1);
    expect(similarity("", "a")).toBe(0);
    expect(similarity("naa autokaran", "naa autokaran autokaran")).toBeGreaterThan(0.6);
  });
});

describe("score / best", () => {
  const song = apple('Rasathi Unna (From "Vaidehi Kaathirundhaal")', "Ilaiyaraaja, P. Jayachandran", "Vaidehi Kaathirundhaal", 263);
  it("prefers the same recording", () => {
    const cands = [
      saavn("Rasathi Unna - Remix", ["DJ Someone"], "Remixes", 200),
      saavn("Rasathi Unna", ["Ilaiyaraaja", "P. Jayachandran"], "Vaidehi Kaathirundhaal", 264),
    ];
    expect(best(song, cands)).toBe(1);
  });
  it("rules out different titles", () => {
    expect(score(song, saavn("Something Else", ["Ilaiyaraaja"]))).toBe(-1);
    expect(best(song, [saavn("Something Else", ["Ilaiyaraaja"])])).toBe(-1);
  });
  it("penalises a very different length", () => {
    const near = score(song, saavn("Rasathi Unna", ["Ilaiyaraaja"], null, 262));
    const far = score(song, saavn("Rasathi Unna", ["Ilaiyaraaja"], null, 120));
    expect(near).toBeGreaterThan(far);
  });
  it("rejects a same-title song by an unrelated artist with a different length", () => {
    expect(best(apple("Believer", "Imagine Dragons", "", 204), [saavn("Believer", ["Local Band"], null, 300)])).toBe(-1);
  });
  it("accepts a title match with no artist or length info when the title is exact", () => {
    expect(best(apple("Kesariya", ""), [saavn("Kesariya", ["Arijit Singh"])])).toBe(0);
  });
});

describe("covers and versions", () => {
  it("rejects a karaoke version by another artist", () => {
    const s = apple("Believer", "Imagine Dragons", "Evolve", 204);
    expect(
      best(s, [saavn("Believer (Originally Perfomed By Imagine Dragons) (Instrumental Karaoke Version)", ["ZZang KARAOKE"], "Vol 6", 203)]),
    ).toBe(-1);
  });
  it("prefers the original over a lofi version of the same artist", () => {
    const s = apple("Kesariya", "Arijit Singh", "Brahmastra", 268);
    expect(
      best(s, [
        saavn("Kesariya (Lofi)", ["Arijit Singh"], "Lofi Hits", 250),
        saavn("Kesariya", ["Pritam", "Arijit Singh"], "Brahmastra", 268),
      ]),
    ).toBe(1);
  });
  it("keeps a version when the Apple Music title asks for it", () => {
    const s = apple("Kesariya (Lofi)", "Arijit Singh", "", 250);
    expect(best(s, [saavn("Kesariya (Lofi)", ["Arijit Singh"], "Lofi Hits", 250)])).toBe(0);
  });
});

describe("query", () => {
  it("uses the clean title and first artist", () => {
    expect(query(apple("Naa Autokaran (From Baasha)", "S. P. Balasubrahmanyam, Deva"))).toBe("naa autokaran s p balasubrahmanyam");
  });
});

describe("parseLines / parseDuration", () => {
  it("parses the Shortcut's lines", () => {
    const t = "Song A ||| Artist A ||| Album A ||| 245.6\n\n ||| no title\nSong B|||Artist B|||Album B|||3:05\nSong C";
    expect(parseLines(t, 100)).toEqual([
      { title: "Song A", artist: "Artist A", album: "Album A", durationSec: 246 },
      { title: "Song B", artist: "Artist B", album: "Album B", durationSec: 185 },
      { title: "Song C", artist: "", album: "", durationSec: null },
    ]);
  });
  it("stops at the limit", () => {
    expect(parseLines("a\nb\nc", 2)).toHaveLength(2);
  });
  it("reads seconds, m:ss and h:mm:ss", () => {
    expect(parseDuration("200")).toBe(200);
    expect(parseDuration("200,4")).toBe(200);
    expect(parseDuration("1:02:03")).toBe(3723);
    expect(parseDuration("x")).toBeNull();
    expect(parseDuration("")).toBeNull();
  });
});
