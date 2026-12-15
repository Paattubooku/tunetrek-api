import { describe, expect, it } from "vitest";
import { type ClusterArtist, clusterArtists } from "../../src/reco/clusters.js";
import { buildOnRepeat, mixArtists, periods, shareRows, shareViable } from "../../src/reco/engine.js";
import { interleave, Pool, rank, spread } from "../../src/reco/rank.js";
import { buildTaste, decay, SongIndex, type StatRow, songKey, type TasteInput, topSongs } from "../../src/reco/taste.js";
import type { TSong } from "../../src/schemas/index.js";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const DAY = 86_400_000;
const img = { small: "s", medium: "m", large: "l" };

let n = 0;
function song(p: Partial<TSong> & { artist?: string; artistId?: string } = {}): TSong {
  n++;
  const { artist, artistId, ...rest } = p;
  return {
    id: `s${n}`,
    type: "song",
    title: `Song ${n}`,
    subtitle: "",
    album: null,
    artists: [{ id: artistId ?? "a1", name: artist ?? "Artist One", role: "primary_artists", permaUrl: "" }],
    language: "tamil",
    year: 2020,
    durationSec: 200,
    explicit: false,
    playCount: 1_000_000,
    image: { ...img, medium: `m${n}` },
    permaUrl: "",
    ...rest,
  };
}
const stat = (s: TSong, p: Partial<StatRow> = {}): StatRow => ({
  song_id: s.id,
  item: s,
  plays: 3,
  completes: 3,
  skips: 0,
  short_score: 3,
  long_score: 3,
  last_event_at: new Date(NOW - DAY).toISOString(),
  ...p,
});
const input = (p: Partial<TasteInput>): TasteInput => ({
  stats: [],
  likedSongs: [],
  likedArtists: [],
  playlistSongs: [],
  recent: [],
  blocked: [],
  languages: [],
  now: NOW,
  ...p,
});

describe("taste model", () => {
  it("decay halves a score every half-life", () => {
    expect(decay(4, NOW - 14 * DAY, NOW, 14)).toBeCloseTo(2);
    expect(decay(4, NOW, NOW, 14)).toBe(4);
  });

  it("same song uploaded twice has one key", () => {
    const a = song({ title: "Rowdy Baby", artistId: "dh" });
    const b = song({ title: "Rowdy Baby (From &quot;Maari 2&quot;)", artistId: "dh" });
    expect(songKey(a)).toBe(songKey(b));
    expect(songKey(a)).not.toBe(songKey(song({ title: "Rowdy Baby", artistId: "other" })));
  });

  it("recent heavy plays outrank old ones; likes and playlists add affinity", () => {
    const fresh = song();
    const old = song();
    const liked = song();
    const t = buildTaste(
      input({
        stats: [stat(fresh), stat(old, { last_event_at: new Date(NOW - 200 * DAY).toISOString() })],
        likedSongs: [{ id: liked.id, item: liked }],
      }),
    );
    const top = topSongs(t, 3).map((x) => x.song.id);
    expect(top[0]).toBe(fresh.id);
    expect(top).toContain(liked.id);
    expect(t.songs.get(old.id)?.affinity).toBeLessThan(t.songs.get(fresh.id)?.affinity ?? 0);
  });

  it("ranks artists by affinity and derives languages from listening when none are set", () => {
    const t = buildTaste(
      input({
        stats: [
          stat(song({ artistId: "ani", artist: "Anirudh" })),
          stat(song({ artistId: "ani", artist: "Anirudh" })),
          stat(song({ artistId: "sid", artist: "Sid Sriram", language: "telugu" }), { short_score: 0.5, long_score: 0.5 }),
        ],
      }),
    );
    expect(t.artists[0]?.id).toBe("ani");
    expect(t.artistScore.get("ani")).toBe(1);
    expect(t.languages[0]).toBe("tamil");
  });

  it("explicit language preference wins", () => {
    const t = buildTaste(input({ stats: [stat(song())], languages: ["Hindi"] }));
    expect(t.languages).toEqual(["hindi"]);
  });

  it("repeatedly skipped songs are marked, liked ones are not", () => {
    const sk = song();
    const t = buildTaste(input({ stats: [stat(sk, { plays: 0, completes: 0, skips: 3, short_score: -1.8, long_score: -1.8 })] }));
    expect(t.skipped.hasId(sk.id)).toBe(true);
    const t2 = buildTaste(
      input({
        stats: [stat(sk, { plays: 0, completes: 0, skips: 3, short_score: -1.8, long_score: -1.8 })],
        likedSongs: [{ id: sk.id, item: sk }],
      }),
    );
    expect(t2.skipped.hasId(sk.id)).toBe(false);
  });

  it("ignores malformed snapshots", () => {
    const t = buildTaste(input({ stats: [{ ...stat(song()), item: { nope: true } }], likedSongs: [{ id: "x", item: null }] }));
    expect(t.songs.size).toBe(0);
  });
});

describe("ranking", () => {
  const base = () => {
    const known = Array.from({ length: 6 }, () => song({ artistId: "ani", artist: "Anirudh" }));
    const taste = buildTaste(input({ stats: known.map((s) => stat(s)), languages: ["tamil"] }));
    return { known, taste };
  };

  it("Pool counts agreement across sources and merges duplicate uploads", () => {
    const s = song({ title: "Kanave" });
    const dup = { ...s, id: "other-id", title: "Kanave (From X)" };
    const pool = new Pool().add([s], "a").add([dup], "b").add([s], "a");
    expect(pool.size).toBe(1);
    expect(pool.all()[0]?.hits).toBe(2);
  });

  it("discover never returns known songs and respects the per-artist cap", () => {
    const { known, taste } = base();
    const fresh = Array.from({ length: 12 }, (_, i) => song({ artistId: `x${i % 4}` }));
    const out = rank(new Pool().add(known, "r").add(fresh, "r").all(), taste, { mode: "discover", size: 30, perArtist: 2 });
    expect(out.some((s) => known.some((k) => k.id === s.id))).toBe(false);
    const counts = new Map<string, number>();
    for (const s of out) counts.set(s.artists[0]?.id ?? "", (counts.get(s.artists[0]?.id ?? "") ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
  });

  it("daily mixes blend familiar and new songs", () => {
    const { known, taste } = base();
    const fresh = Array.from({ length: 20 }, (_, i) => song({ artistId: `n${i}` }));
    const out = rank(new Pool().add(known, "seed").add(fresh, "radio").all(), taste, { mode: "daily", size: 10, perArtist: 4 });
    const k = out.filter((s) => known.some((x) => x.id === s.id)).length;
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThanOrEqual(6);
    expect(out.length).toBe(10);
  });

  it("drops blocked songs, blocked artists, skipped songs and other languages", () => {
    const keep = Array.from({ length: 10 }, (_, i) => song({ artistId: `k${i}` }));
    const blockedSong = song();
    const blockedArtist = song({ artistId: "bad" });
    const hindi = song({ language: "hindi", artistId: "h" });
    const skipped = song({ artistId: "sk" });
    const taste = buildTaste(
      input({
        stats: [stat(skipped, { plays: 0, completes: 0, skips: 4, short_score: -2, long_score: -2 })],
        blocked: [
          { item_type: "song", item_id: blockedSong.id },
          { item_type: "artist", item_id: "bad" },
        ],
        languages: ["tamil"],
      }),
    );
    const out = rank(new Pool().add([...keep, blockedSong, blockedArtist, hindi, skipped], "r").all(), taste, {
      mode: "continue",
      size: 20,
      perArtist: 3,
    });
    const ids = out.map((s) => s.id);
    for (const bad of [blockedSong, blockedArtist, hindi, skipped]) expect(ids).not.toContain(bad.id);
    expect(ids.length).toBe(10);
  });

  it("relaxes the language filter rather than return almost nothing", () => {
    const taste = buildTaste(input({ languages: ["tamil"] }));
    const out = rank(new Pool().add([song({ language: "hindi" }), song({ language: "hindi", artistId: "z" })], "r").all(), taste, {
      mode: "continue",
      size: 20,
      perArtist: 3,
    });
    expect(out.length).toBe(2);
  });

  it("songs found by more seeds rank higher", () => {
    const taste = buildTaste(input({}));
    const a = song({ artistId: "p" });
    const b = song({ artistId: "q" });
    const out = rank(new Pool().add([a, b], "r1").add([b], "r2").add([b], "r3").all(), taste, {
      mode: "continue",
      size: 2,
      perArtist: 2,
    });
    expect(out[0]?.id).toBe(b.id);
  });

  it("spread avoids the same artist back to back", () => {
    const xs = [song({ artistId: "a" }), song({ artistId: "a" }), song({ artistId: "b" }), song({ artistId: "b" })];
    const out = spread(xs);
    for (let i = 1; i < out.length; i++) expect(out[i]?.artists[0]?.id).not.toBe(out[i - 1]?.artists[0]?.id);
  });
});

describe("clusters", () => {
  const A = (id: string, affinity: number, language: string, similar: string[] = []): ClusterArtist => ({
    id,
    name: id,
    affinity,
    short: 0,
    songs: 1,
    language,
    similar,
  });

  it("joins similar artists of the same language and keeps languages apart", () => {
    const out = clusterArtists(
      [
        A("ani", 10, "tamil", ["sid"]),
        A("sid", 8, "tamil"),
        A("arijit", 9, "hindi", ["shreya"]),
        A("shreya", 5, "hindi"),
        A("x", 7, "telugu", ["ani"]),
      ],
      [],
    );
    const sets = out.map((c) => c.artists.map((a) => a.id).sort());
    expect(sets).toContainEqual(["ani", "sid"]);
    expect(sets).toContainEqual(["arijit", "shreya"]);
    expect(sets).toContainEqual(["x"]);
  });

  it("artists on the same songs join, and tiny single-artist clusters fold in", () => {
    const out = clusterArtists([A("a", 10, "tamil"), A("b", 9, "tamil"), A("tiny", 0.5, "tamil")], [["a", "b"]]);
    expect(out).toHaveLength(1);
    expect(out[0]?.artists.map((a) => a.id)).toEqual(["a", "b", "tiny"]);
  });

  it("caps the number of mixes", () => {
    const out = clusterArtists(
      Array.from({ length: 10 }, (_, i) => A(`a${i}`, 10, `l${i}`)),
      [],
      3,
    );
    expect(out).toHaveLength(3);
  });
});

describe("engine helpers", () => {
  it("periods use India time and Monday weeks", () => {
    // 2026-12-06 20:00 UTC is Monday 2026-12-07 01:30 IST.
    expect(periods(Date.parse("2026-12-06T20:00:00Z"))).toEqual({ day: "2026-12-07", week: "2026-12-07", slot: "2026-12-07-0" });
    expect(periods(Date.parse("2026-12-04T12:00:00Z")).week).toBe("2026-11-30");
  });

  it("On Repeat needs enough repeated songs", () => {
    const few = buildTaste(input({ stats: [stat(song())] }));
    expect(buildOnRepeat(few, NOW)).toBeNull();
    const many = buildTaste(input({ stats: Array.from({ length: 10 }, (_, i) => stat(song({ artistId: `r${i}` }))) }));
    const m = buildOnRepeat(many, NOW);
    expect(m?.songs).toHaveLength(10);
    expect(m?.covers.length).toBe(4);
  });
});

describe("ranking fill pass", () => {
  it("a one-artist listener still gets a full mix, discovery keeps its cap", () => {
    const one = Array.from({ length: 20 }, () => song({ artistId: "solo" }));
    const taste = buildTaste(input({}));
    expect(rank(new Pool().add(one, "r").all(), taste, { mode: "continue", size: 12, perArtist: 2 })).toHaveLength(6);
    expect(rank(new Pool().add(one, "r").all(), taste, { mode: "discover", size: 12, perArtist: 2 })).toHaveLength(2);
  });
});

describe("same song across uploads", () => {
  const withArtists = (title: string, ids: string[]) =>
    song({ title, artists: ids.map((id) => ({ id, name: id, role: "primary_artists", permaUrl: "" })) });

  it("matches when the title matches and any artist is shared, in any order", () => {
    const idx = new SongIndex().add(withArtists("Thuli Thuli", ["tanvi", "yuvan"]));
    expect(idx.has(withArtists("Thuli Thuli (From &quot;Paiya&quot;)", ["yuvan", "haricharan"]))).toBe(true);
    expect(idx.has(withArtists("Thuli Thuli", ["someone-else"]))).toBe(false);
    expect(idx.has(withArtists("Other Song", ["yuvan"]))).toBe(false);
  });

  it("Pool merges those uploads and counts both sources", () => {
    const a = withArtists("Idhazhin Oram (The Innocence of Love)", ["ani", "ajesh"]);
    const b = withArtists("Idhazhin Oram (From &quot;3 [Tamil]&quot;)", ["ajesh", "ani"]);
    const pool = new Pool().add([a], "r1").add([b], "r2");
    expect(pool.size).toBe(1);
    expect(pool.all()[0]?.hits).toBe(2);
  });
});

describe("mix shaping", () => {
  const withArtists = (ids: string[]) => song({ artists: ids.map((id) => ({ id, name: id, role: "primary_artists", permaUrl: "" })) });

  it("interleave alternates familiar and new", () => {
    const k = [song(), song()];
    const nw = [song(), song(), song()];
    expect(interleave(k, nw).map((s) => s.id)).toEqual([k[0]?.id, nw[0]?.id, k[1]?.id, nw[1]?.id, nw[2]?.id]);
  });

  it("daily mixes start with a familiar song and alternate", () => {
    const known = Array.from({ length: 5 }, (_, i) => song({ artistId: `k${i}` }));
    const taste = buildTaste(input({ stats: known.map((s) => stat(s)) }));
    const fresh = Array.from({ length: 5 }, (_, i) => song({ artistId: `n${i}` }));
    const out = rank(new Pool().add(known, "seed").add(fresh, "radio").all(), taste, { mode: "daily", size: 10, perArtist: 3 });
    const isKnown = out.map((s) => known.some((k) => k.id === s.id));
    expect(isKnown.slice(0, 4)).toEqual([true, false, true, false]);
  });

  it("every main artist counts towards the cap, focus artists get twice as much", () => {
    const taste = buildTaste(input({}));
    const feat = Array.from({ length: 8 }, (_, i) => withArtists([`lead${i}`, "ani"]));
    const out = rank(new Pool().add(feat, "r").all(), taste, { mode: "discover", size: 8, perArtist: 2 });
    expect(out).toHaveLength(2);
    const focused = rank(new Pool().add(feat, "r").all(), taste, { mode: "discover", size: 8, perArtist: 2, focus: new Set(["ani"]) });
    expect(focused).toHaveLength(4);
  });

  it("songs used by an earlier mix are excluded", () => {
    const taste = buildTaste(input({}));
    const xs = Array.from({ length: 6 }, (_, i) => song({ artistId: `z${i}` }));
    const used = new SongIndex().add(xs[0] as TSong).add(xs[1] as TSong);
    const out = rank(new Pool().add(xs, "r").all(), taste, { mode: "continue", size: 6, perArtist: 2, exclude: used });
    expect(out.map((s) => s.id)).not.toContain(xs[0]?.id);
    expect(out).toHaveLength(4);
  });

  it("perAlbum keeps one song per album when asked", () => {
    const taste = buildTaste(input({}));
    const xs = Array.from({ length: 6 }, (_, i) => song({ artistId: `y${i}`, album: { id: i < 3 ? "coolie" : `al${i}`, name: "A" } }));
    const capped = rank(new Pool().add(xs, "r").all(), taste, { mode: "because", size: 6, perArtist: 2, perAlbum: 1 });
    expect(capped.filter((s) => s.album?.id === "coolie")).toHaveLength(1);
    expect(capped).toHaveLength(4);
    expect(rank(new Pool().add(xs, "r").all(), taste, { mode: "because", size: 6, perArtist: 2 })).toHaveLength(6);
  });

  it("shareRows shows each song in one row and splits shared songs fairly", () => {
    const shared = Array.from({ length: 6 }, (_, i) => song({ artistId: `s${i}` }));
    const own = Array.from({ length: 2 }, (_, i) => song({ artistId: `o${i}` }));
    const [a = [], b = []] = shareRows([[...shared], [...shared, ...own]], 15);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(5);
    const ids = [...a, ...b].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shareViable drops a too-short row and gives its songs to the others", () => {
    const shared = Array.from({ length: 12 }, (_, i) => song({ artistId: `v${i}` }));
    // Split three ways each row gets 4 (all hidden); the last (least-played seed) goes, the other two get 6.
    const out = shareViable([[...shared], [...shared], [...shared]], 15, 5);
    expect(out.map((l) => l.length)).toEqual([6, 6, 0]);
    const ids = out.flat().map((s) => s.id);
    expect(new Set(ids).size).toBe(12);
    expect(shareViable([[...shared].slice(0, 3)], 15, 5)).toEqual([[]]);
  });

  it("mix subtitles name the artists the mix is really made of", () => {
    const xs = [withArtists(["a"]), withArtists(["a"]), withArtists(["b"]), withArtists(["c"])];
    expect(mixArtists(xs, new Set(["c"])).map((a) => a.id)).toEqual(["a", "c", "b"]);
  });
});

describe("daily mix identity", () => {
  it("replays only familiar songs from the mix's own artists", () => {
    const mine = song({ artistId: "focus" });
    const other = song({ artistId: "elsewhere" });
    const taste = buildTaste(input({ stats: [stat(mine), stat(other)] }));
    const fresh = Array.from({ length: 6 }, (_, i) => song({ artistId: `f${i}` }));
    const out = rank(new Pool().add([mine, other, ...fresh], "r").all(), taste, {
      mode: "daily",
      size: 10,
      perArtist: 3,
      focus: new Set(["focus"]),
    });
    const ids = out.map((s) => s.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(other.id);
  });
});
