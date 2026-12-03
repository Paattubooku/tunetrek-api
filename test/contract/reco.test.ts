import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { continueFrom, forYou } from "../../src/reco/engine.js";
import { queueRadio } from "../../src/services/radio.js";
import { EGRESS, fx, seen, server, trustIp } from "../helpers.js";

const app = createApp();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  seen.length = 0;
  trustIp(EGRESS);
});

/** A tiny stand-in for supabase-js: every query on a table resolves to that table's rows. */
function fakeDb(tables: Record<string, unknown[]>) {
  const upserts: { table: string; row: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const result = { data: tables[table] ?? [], error: null };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "in", "eq"]) q[m] = () => q;
    q.maybeSingle = () => Promise.resolve({ data: (tables[table] ?? [])[0] ?? null, error: null });
    q.upsert = (row: Record<string, unknown>) => {
      upserts.push({ table, row });
      return Promise.resolve({ error: null });
    };
    // biome-ignore lint/suspicious/noThenProperty: a fake supabase-js query must be awaitable like the real one
    q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result).then(res, rej);
    return q;
  };
  return { sb: { from } as unknown as SupabaseClient, upserts };
}

const songs = fx("search-songs").results as Record<string, any>[];
const snap = (raw: Record<string, any>) => ({
  id: raw.id,
  type: "song",
  title: raw.title,
  subtitle: "",
  album: null,
  artists: (raw.more_info?.artistMap?.primary_artists ?? []).map((a: any) => ({
    id: a.id,
    name: a.name,
    role: "primary_artists",
    permaUrl: "",
  })),
  language: raw.language,
  year: Number(raw.year) || null,
  durationSec: 200,
  explicit: false,
  image: { small: raw.image, medium: raw.image, large: raw.image },
  permaUrl: "",
});
const recent = new Date(Date.now() - 3600_000).toISOString();
const stats = songs.map((s) => ({
  song_id: s.id,
  item: snap(s),
  plays: 4,
  completes: 4,
  skips: 0,
  short_score: 4,
  long_score: 4,
  last_event_at: recent,
}));

describe("recommendation routes", () => {
  for (const [method, path] of [
    ["GET", "/v1/me/for-you"],
    ["GET", "/v1/me/mixes/daily-1"],
    ["POST", "/v1/me/listen"],
    ["POST", "/v1/me/continue"],
    ["GET", "/v1/me/not-interested"],
    ["POST", "/v1/me/not-interested"],
    ["DELETE", "/v1/me/not-interested/song/abc"],
  ] as const) {
    it(`${method} ${path} requires a bearer token`, async () => {
      const res = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
      });
      expect(res.status).toBe(401);
    });
  }

  it("are documented in the OpenAPI spec", async () => {
    const spec = await (await app.request("/openapi.json")).json();
    for (const p of ["/v1/me/for-you", "/v1/me/mixes/{id}", "/v1/me/listen", "/v1/me/continue", "/v1/me/not-interested"])
      expect(spec.paths[p]).toBeTruthy();
  });
});

describe("queue radio", () => {
  it("seeds one station with many songs and sends the language cookie on both calls", async () => {
    const out = await queueRadio(["a", "b", "a", "c"], ["tamil", "english"], 30);
    expect(out.length).toBeGreaterThan(0);
    const create = seen.find((s) => s.call === "webradio.createEntityStation");
    const get = seen.find((s) => s.call === "webradio.getSong");
    expect(create?.params.get("entity_type")).toBe("queue");
    expect(JSON.parse(create?.params.get("entity_id") ?? "[]")).toEqual(["a", "b", "c"]);
    expect(get?.params.get("next")).toBe("1");
    expect(get?.params.get("k")).toBe("30");
    for (const s of [create, get]) expect(decodeURIComponent(s?.cookie ?? "")).toContain("L=tamil,english");
  });

  it("returns nothing without seeds and makes no call", async () => {
    expect(await queueRadio([], ["tamil"])).toEqual([]);
    expect(seen.length).toBe(0);
  });
});

describe("engine", () => {
  it("is a cold start with too little history", async () => {
    const { sb } = fakeDb({ song_stats: stats.slice(0, 1) });
    const r = await forYou(sb, "u1");
    expect(r.coldStart).toBe(true);
    expect(r.mixes).toEqual([]);
  });

  it("builds and stores mixes, then serves them from storage for the same period", async () => {
    const { sb, upserts } = fakeDb({ song_stats: stats, preferences: [{ languages: ["hindi", "english", "tamil"] }] });
    const r = await forYou(sb, "u1");
    expect(r.coldStart).toBe(false);
    expect(r.mixes.map((m) => m.id)).toContain("daily-1");
    const stored = upserts.filter((u) => u.table === "reco_mixes").map((u) => u.row.mix_id);
    expect(stored).toEqual(expect.arrayContaining(["daily", "discover", "because"]));
    for (const m of r.mixes) {
      expect(m.songs.length).toBeGreaterThan(0);
      expect(new Set(m.songs.map((s) => s.id)).size).toBe(m.songs.length);
    }

    // Second request in the same period: nothing rebuilt, no JioSaavn calls for stored mixes.
    const rows = upserts.map((u) => u.row);
    const again = fakeDb({ song_stats: stats, reco_mixes: rows });
    seen.length = 0;
    await forYou(again.sb, "u1");
    expect(again.upserts).toHaveLength(0);
    expect(seen.filter((s) => s.call.startsWith("webradio"))).toHaveLength(0);
  });

  it("hides blocked songs from stored mixes immediately", async () => {
    const { sb, upserts } = fakeDb({ song_stats: stats });
    await forYou(sb, "u1");
    const rows = upserts.map((u) => u.row);
    const daily = (rows.find((r) => r.mix_id === "daily")?.payload as { songs: { id: string }[] }[] | undefined) ?? [];
    const victim = daily[0]?.songs[0]?.id;
    expect(victim).toBeTruthy();
    const after = await forYou(
      fakeDb({ song_stats: stats, reco_mixes: rows, not_interested: [{ item_type: "song", item_id: victim }] }).sb,
      "u1",
    );
    for (const m of after.mixes) expect(m.songs.map((s) => s.id)).not.toContain(victim);
  });

  it("continue excludes what is already queued", async () => {
    const { sb } = fakeDb({ song_stats: stats });
    const queued = songs.map((s) => s.id as string);
    const out = await continueFrom(sb, queued.slice(0, 2), queued);
    for (const s of out) expect(queued).not.toContain(s.id);
  });
});

describe("radio routes", () => {
  for (const [method, path] of [
    ["GET", "/v1/me/radio"],
    ["POST", "/v1/me/radio/stations"],
    ["POST", "/v1/me/radio/next"],
  ] as const) {
    it(`${method} ${path} requires a bearer token`, async () => {
      const res = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
      });
      expect(res.status).toBe(401);
    });
  }

  it("GET /v1/radio/browse returns shelves for the given languages with the language cookie", async () => {
    const res = await app.request("/v1/radio/browse?lang=tamil,hindi");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.shelves.map((s: { key: string }) => s.key)).toEqual(["moods", "decades", "artists", "devotional", "kids"]);
    const calls = seen.filter((s) => s.call === "webradio.getFeaturedStations");
    expect(calls.map((c) => c.params.get("language")).sort()).toEqual(["hindi", "tamil"]);
    expect(res.headers.get("cache-control")).toContain("s-maxage");
  });

  it("starts My Radio from the listener's taste and filters later batches", async () => {
    const { startPersonal, nextSongs } = await import("../../src/reco/radio.js");
    const { sb } = fakeDb({ song_stats: stats });
    const r = await startPersonal(sb, "mine");
    expect(r?.stationId.startsWith("st-1")).toBe(true);
    expect(r?.songs.length).toBeGreaterThan(0);
    const create = seen.find((s) => s.call === "webradio.createEntityStation");
    expect(JSON.parse(create?.params.get("entity_id") ?? "[]").length).toBeGreaterThan(0);
    // Discovery never plays a song the listener has played.
    const disc = await nextSongs(sb, "st-1", { mode: "discovery", exclude: [], sessionSkips: [], limit: 10 });
    const played = new Set(stats.map((s) => s.song_id));
    expect(disc.every((s) => !played.has(s.id))).toBe(true);
  });
});
