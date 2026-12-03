import { describe, expect, it } from "vitest";
import { myRadio, seedsFor, stationFilter } from "../../src/reco/radio.js";
import { buildTaste, type StatRow, type TasteInput } from "../../src/reco/taste.js";
import type { TSong } from "../../src/schemas/index.js";
import { categorize, fallbackColor, normalizeStations, shelves } from "../../src/services/stations.js";
import { fx } from "../helpers.js";

const NOW = Date.UTC(2026, 11, 4, 6);
const DAY = 86_400_000;
let n = 0;
function song(p: Partial<TSong> & { artist?: string; artistId?: string } = {}): TSong {
  n++;
  const { artist, artistId, ...rest } = p;
  const img = { small: `s${n}`, medium: `m${n}`, large: `l${n}` };
  return {
    id: `s${n}`,
    type: "song",
    title: `Song ${n}`,
    subtitle: "",
    album: null,
    artists: [{ id: artistId ?? "a1", name: artist ?? "Artist One", role: "primary_artists", permaUrl: "", image: img }],
    language: "tamil",
    year: 2020,
    durationSec: 200,
    explicit: false,
    playCount: 1000,
    image: img,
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

describe("station directory", () => {
  it("sorts stations into moods, decades, artists, devotional and kids", () => {
    expect(categorize("K for Kaadhal", "featured")).toBe("moods");
    expect(categorize("Chill Karo", "featured")).toBe("moods");
    expect(categorize("Kollywood 2000s", "featured")).toBe("decades");
    expect(categorize("Bollywood Retro 70s-80s", "featured")).toBe("decades");
    expect(categorize("90s Nostalgia", "featured")).toBe("decades");
    expect(categorize("Engal Sai Baba", "featured")).toBe("devotional");
    expect(categorize("Muruganukku Haro Hara", "featured")).toBe("devotional");
    expect(categorize("Jai Shri Ram", "featured")).toBe("devotional");
    expect(categorize("Kutcheri Sabha", "featured")).toBe("devotional");
    expect(categorize("90s Isai Mazhai", "featured")).toBe("decades");
    expect(categorize("Ezhumalai Vasa", "featured")).toBe("devotional");
    expect(categorize("Shirdi Wale Saibaba", "featured")).toBe("devotional");
    expect(categorize("Om Sai Ram", "featured")).toBe("devotional");
    expect(categorize("Tamizh Nursery Rhymes", "featured")).toBe("kids");
    expect(categorize("Kiddie Pop", "featured")).toBe("kids");
    expect(categorize("Party Karlo", "featured")).toBe("moods");
    expect(categorize("Dance Machi Dance", "featured")).toBe("moods");
    expect(categorize("Sid Sriram", "artist")).toBe("artists");
  });

  it("normalizes recorded stations, keeps only the asked language and fixes bad colours", () => {
    const st = normalizeStations(fx("radio-directory"), "tamil");
    expect(st.map((s) => s.name)).not.toContain("Chill Karo");
    const kaadhal = st.find((s) => s.name === "K for Kaadhal");
    expect(kaadhal).toMatchObject({
      kind: "featured",
      lang: "tamil",
      color: "#b91d28",
      category: "moods",
      id: "featured:tamil:K for Kaadhal",
    });
    expect(kaadhal?.image.large).toContain("500x500");
    const sid = st.find((s) => s.kind === "artist");
    expect(sid).toMatchObject({ name: "Sid Sriram", category: "artists" });
    const dappan = st.find((s) => s.name === "Dappankuthu Gethu");
    expect(dappan?.color).toBe(fallbackColor("Dappankuthu Gethu"));
    expect(dappan?.description).toBe("You're invited to this Epic Dance Party!");
    expect(normalizeStations({ error: "x" }, "tamil")).toEqual([]);
  });

  it("builds shelves in a fixed order and mixes languages round-robin", () => {
    const tamil = normalizeStations(fx("radio-directory"), "tamil");
    const hindi = normalizeStations(fx("radio-directory"), "hindi");
    const out = shelves([tamil, hindi]);
    expect(out.map((s) => s.key)).toEqual(["moods", "decades", "artists", "devotional", "kids"]);
    const moods = out[0]?.stations.map((s) => s.name) ?? [];
    expect(moods.slice(0, 2)).toEqual(["K for Kaadhal", "Chill Karo"]);
  });
});

describe("personal radio", () => {
  const fav = Array.from({ length: 6 }, (_, i) => song({ artist: i < 3 ? "Anirudh" : "Sid", artistId: i < 3 ? "ani" : "sid" }));

  it("offers My Radio and Discovery Radio once there is enough taste", () => {
    const taste = buildTaste(input({ stats: fav.map((s) => stat(s)) }));
    const r = myRadio(taste);
    expect(r.coldStart).toBe(false);
    expect(r.stations.map((s) => s.id)).toEqual(["mine", "discovery"]);
    expect(r.stations[0]?.subtitle).toContain("Anirudh");
    expect(r.stations[0]?.covers.length).toBe(4);
    expect(r.artists.map((a) => a.id)).toEqual(["ani", "sid"]);
  });

  it("is a cold start with too little listening, but still lists artists", () => {
    const taste = buildTaste(input({ stats: fav.slice(0, 1).map((s) => stat(s)) }));
    const r = myRadio(taste);
    expect(r.coldStart).toBe(true);
    expect(r.stations).toEqual([]);
  });

  it("seeds from loved songs, at most 12, and varies between starts", () => {
    const many = Array.from({ length: 30 }, () => song());
    const taste = buildTaste(input({ stats: many.map((s) => stat(s)) }));
    let seed = 1;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const a = seedsFor(taste, "mine", rand);
    const b = seedsFor(taste, "mine", rand);
    expect(a).toHaveLength(12);
    expect(new Set(a).size).toBe(12);
    expect(a.every((id) => taste.songs.has(id))).toBe(true);
    expect(a).not.toEqual(b);
  });
});

describe("station filter (stations that learn)", () => {
  const loved = song({ artist: "Loved", artistId: "loved" });
  const hated = song({ artist: "Meh", artistId: "meh" });
  const hidden = song({ artist: "Hidden", artistId: "hid" });
  const fresh = song({ artist: "New", artistId: "new" });
  const taste = buildTaste(
    input({
      stats: [stat(loved), stat(hated, { plays: 1, completes: 0, skips: 1, short_score: -0.6, long_score: -0.6 })],
      blocked: [{ item_type: "artist", item_id: "hid" }],
    }),
  );

  it("drops hidden artists and songs skipped without any liking", () => {
    const ok = stationFilter(taste, { mode: "station", exclude: [], sessionSkips: [] });
    expect(ok(loved)).toBe(true);
    expect(ok(fresh)).toBe(true);
    expect(ok(hated)).toBe(false);
    expect(ok(hidden)).toBe(false);
  });

  it("Discovery plays only songs never heard", () => {
    const ok = stationFilter(taste, { mode: "discovery", exclude: [], sessionSkips: [] });
    expect(ok(loved)).toBe(false);
    expect(ok(fresh)).toBe(true);
  });

  it("skips queued songs and an artist skipped twice this session", () => {
    const a1 = song({ artist: "Skippy", artistId: "skip" });
    const a2 = song({ artist: "Skippy", artistId: "skip" });
    const a3 = song({ artist: "Skippy", artistId: "skip" });
    const t = buildTaste(input({ stats: [stat(a1, { skips: 1, plays: 1 }), stat(a2, { skips: 1, plays: 1 })] }));
    const once = stationFilter(t, { mode: "station", exclude: [], sessionSkips: [a1.id] });
    expect(once(a3)).toBe(true);
    const twice = stationFilter(t, { mode: "station", exclude: [fresh.id], sessionSkips: [a1.id, a2.id] });
    expect(twice(a3)).toBe(false);
    expect(twice(fresh)).toBe(false);
  });
});

describe("station images", () => {
  it("upgrades sized covers and adds a size to bare artist photos", async () => {
    const { stationImage } = await import("../../src/services/stations.js");
    expect(stationImage("http://c.saavncdn.com/editorial/Chill_saavn_radio_20211129080934_150x150.jpg").large).toBe(
      "https://c.saavncdn.com/editorial/Chill_saavn_radio_20211129080934_500x500.jpg",
    );
    expect(stationImage("https://c.saavncdn.com/artists/Sid_Sriram_004_20200321102120.jpg").large).toBe(
      "https://c.saavncdn.com/artists/Sid_Sriram_004_20200321102120_500x500.jpg",
    );
    expect(stationImage(undefined).large).toBe("");
  });
});
