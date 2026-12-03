import { describe, expect, it } from "vitest";
import { parseTolerant } from "../../src/saavn/client.js";
import { normalizeCard } from "../../src/saavn/normalize/card.js";
import { decode, image, num } from "../../src/saavn/normalize/common.js";
import { normalizeLaunch } from "../../src/saavn/normalize/home.js";
import { normalizeRadioSongs } from "../../src/saavn/normalize/radio.js";
import { normalizeSong } from "../../src/saavn/normalize/song.js";
import { Card, Song } from "../../src/schemas/index.js";
import { fx } from "../helpers.js";

const FORBIDDEN = /encrypted_media_url|media_preview_url|vlink|encrypted_drm|rights/;

describe("common", () => {
  it("decodes entities", () => {
    expect(decode("From &quot;X&quot; &amp; Y &#039;z&#039; &#x41;")).toBe("From \"X\" & Y 'z' A");
  });
  it("upgrades images to https and three sizes", () => {
    const i = image("http://c.saavncdn.com/492/Scene-Tamil-2026-150x150.jpg");
    expect(i).toEqual({
      small: "https://c.saavncdn.com/492/Scene-Tamil-2026-50x50.jpg",
      medium: "https://c.saavncdn.com/492/Scene-Tamil-2026-150x150.jpg",
      large: "https://c.saavncdn.com/492/Scene-Tamil-2026-500x500.jpg",
    });
  });
  it("coerces numbers", () => {
    expect(num("188")).toBe(188);
    expect(num("")).toBeNull();
    expect(num("abc")).toBeNull();
  });
});

describe("song", () => {
  const raw = fx("search-songs").results[0];
  it("normalises and strips every media field", () => {
    const s = normalizeSong(raw);
    expect(Song.parse(s)).toBeTruthy();
    expect(s.durationSec).toBe(188);
    expect(s.year).toBe(2026);
    expect(s.title).toContain('"The Paradise"');
    expect(JSON.stringify(s)).not.toMatch(FORBIDDEN);
    expect(Object.keys(s).some((k) => k.includes("media"))).toBe(false);
  });
  it("raw fixture does carry the media key (so the strip is real)", () => {
    expect(JSON.stringify(raw)).toMatch(/encrypted_media_url/);
  });
});

describe("cards and home", () => {
  it("never throws on an unknown type", () => {
    const c = normalizeCard({ id: "x", type: "brand_new_thing", title: "T", image: "http://a/50x50.jpg", perma_url: "http://p" });
    expect(Card.parse(c)).toBeTruthy();
    expect(c.type).toBe("brand_new_thing");
  });
  it("home drops history/global_config/browse_discover, keeps editorial promo rows, and keeps city separate", () => {
    const n = normalizeLaunch(fx("launch-chennai"));
    const keys = n.sections.map((s) => s.key);
    for (const bad of ["history", "global_config", "browse_discover", "city_mod"]) expect(keys).not.toContain(bad);
    const titles = n.sections.map((s) => s.title);
    for (const t of ["Fresh Hits", "Top Genres & Moods", "Best Of 90s", "Top K-Pop"]) expect(titles).toContain(t);
    expect(titles).not.toContain("Trending Podcasts"); // only podcast shows: nothing the app can open
    for (const s of n.sections) for (const c of s.items) expect(["song", "album", "playlist", "artist", "radio_station"]).toContain(c.type);
    expect(n.city?.title).toMatch(/Chennai/);
    expect(JSON.stringify(n)).not.toMatch(FORBIDDEN);
    const positions = n.sections.map((s) => s.position);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
  it("inserts top searches right after new_trending", () => {
    const top = {
      key: "top_searches",
      title: "Top Searches",
      position: 0,
      items: [normalizeCard({ id: "a", type: "song", title: "A", image: "", perma_url: "" })],
    };
    const keys = normalizeLaunch(fx("launch-chennai"), top).sections.map((s) => s.key);
    expect(keys[keys.indexOf("new_trending") + 1]).toBe("top_searches");
  });
});

describe("radio shapes", () => {
  const song = fx("search-songs").results[0];
  it("handles keyed objects", () => {
    expect(normalizeRadioSongs({ stationid: "s", 0: { song }, 1: { song: { ...song, id: "b" } } }).map((s) => s.id)).toEqual([
      song.id,
      "b",
    ]);
  });
  it("handles the k=1 shape and errors", () => {
    expect(normalizeRadioSongs({ song })).toHaveLength(1);
    expect(normalizeRadioSongs({ stationid: "s", error: "No new song found" })).toEqual([]);
  });
});

describe("tolerant parser", () => {
  it("passes valid JSON through", () => {
    expect(parseTolerant('{"a":"b"}')).toEqual({ a: "b" });
  });
  it("repairs unescaped inner quotes (recorded broken payload)", () => {
    const broken = '{"title":"Nenjame (From "Dude")","subtitle":"A, B - Dude","n":"1"}';
    expect(() => JSON.parse(broken)).toThrow();
    expect(parseTolerant(broken)).toEqual({ title: 'Nenjame (From "Dude")', subtitle: "A, B - Dude", n: "1" });
  });
});
