import { z } from "@hono/zod-openapi";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { Album, Artist, Card, Home, Playlist, Section, Song } from "../../src/schemas/index.js";
import { EGRESS, fx, seen, server, trustIp } from "../helpers.js";

const app = createApp();
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
const FORBIDDEN = /encrypted_media_url|media_preview_url|vlink|encrypted_drm|"rights"|generateAuthToken/;

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  seen.length = 0;
  trustIp(EGRESS);
});

async function json(path: string, headers?: Record<string, string>) {
  const res = await get(path, headers);
  const text = await res.text();
  return { res, text, body: JSON.parse(text) };
}

describe("home + geo (G1)", () => {
  for (const [city, state] of [
    ["Mumbai", "MH"],
    ["Hyderabad", "TG"],
    ["Chennai", "TN"],
  ] as const) {
    it(`?city=${city} returns its own city section, matched`, async () => {
      const { res, body, text } = await json(`/v1/home?city=${city}&state=${state}`);
      expect(res.status).toBe(200);
      expect(Home.parse(body)).toBeTruthy();
      expect(body.city.title).toContain(city);
      expect(body.location).toMatchObject({ city, matched: true, source: "query" });
      expect(text).not.toMatch(FORBIDDEN);
      expect(text).not.toContain(EGRESS);
    });
  }

  it("the three city lists differ", async () => {
    const ids = async (c: string) => (await json(`/v1/home?city=${c}`)).body.city.items.map((i: { id: string }) => i.id).join(",");
    const [m, h, c] = await Promise.all([ids("Mumbai"), ids("Hyderabad"), ids("Chennai")]);
    expect(new Set([m, h, c]).size).toBe(3);
  });

  it("sends the egress IP (not the client IP) with that city in the cookie", async () => {
    await get("/v1/home?city=Hyderabad&state=TG", { "x-real-ip": "49.206.118.191" });
    const launch = seen.filter((s) => s.call === "webapi.getLaunchData" && s.cookie?.includes("geo="));
    expect(launch).toHaveLength(1);
    const cookie = decodeURIComponent(launch[0]?.cookie ?? "");
    expect(cookie).toContain(`geo=${EGRESS},IN,Telangana,Hyderabad,500001`);
    expect(cookie).not.toContain("49.206.118.191");
  });

  it("asks for top searches in the chosen language (home and /v1/top-searches)", async () => {
    await get("/v1/home?city=Chennai&lang=tamil");
    await get("/v1/top-searches?lang=tamil,english");
    const top = seen.filter((s) => s.call === "content.getTopSearches").map((s) => decodeURIComponent(s.cookie ?? ""));
    expect(top).toHaveLength(2);
    expect(top[0]).toContain("L=tamil");
    expect(top[1]).toContain("L=tamil,english");
  });

  it("falls back to the state's main city when the user's city has no city section", async () => {
    trustIp(EGRESS);
    const { body } = await json("/v1/home?city=Tambaram&state=TN");
    expect(body.city?.title).toContain("Chennai");
    expect(body.location).toMatchObject({ city: "Tambaram", matched: false });
    const cities = seen
      .filter((s) => s.call === "webapi.getLaunchData" && s.cookie?.includes("geo="))
      .map((s) => decodeURIComponent(s.cookie ?? "").match(/geo=[^,]+,IN,[^,]*,([^,]+)/)?.[1]);
    expect(cities).toEqual(["Tambaram", "Tambaram", "Chennai"]);
  });

  it("on mismatch forces a fresh egress IP and retries exactly once", async () => {
    trustIp("198.51.100.99"); // JioSaavn does not trust the cached egress IP → mismatch
    const { body } = await json("/v1/home?city=Mumbai&state=MH");
    const withGeo = seen.filter((s) => s.call === "webapi.getLaunchData" && s.cookie?.includes("geo="));
    expect(withGeo).toHaveLength(2); // first try + one retry, no more
    expect(body.location.matched).toBe(false);
    expect(body.city.title).toContain("Chennai"); // data still returned
  });

  it("header-located home is private/no-store; query-located is CDN cacheable", async () => {
    const h = await get("/v1/home", { "x-vercel-ip-city": "Mumbai", "x-vercel-ip-country": "IN", "x-vercel-ip-country-region": "MH" });
    expect(h.headers.get("cache-control")).toBe("private, no-store");
    expect((await h.json()).location).toMatchObject({ city: "Mumbai", source: "headers" });
    const q = await get("/v1/home?city=Mumbai");
    expect(q.headers.get("cache-control")).toMatch(/^public, s-maxage=1200/);
  });

  it("user lang overrides state defaults in the cookie", async () => {
    await get("/v1/home?city=Hyderabad&state=TG&lang=tamil,english");
    const c = seen.find((s) => s.call === "webapi.getLaunchData" && s.cookie?.includes("geo="))?.cookie ?? "";
    expect(c).toContain("L=tamil%2Cenglish");
  });

  it("second request is a cache hit with no upstream call", async () => {
    await get("/v1/home?city=Chennai");
    const n = seen.length;
    const r = await get("/v1/home?city=Chennai");
    expect(seen.length).toBe(n);
    expect(r.headers.get("server-timing")).toContain("cache;desc=hit");
  });

  it("/v1/home/city returns only the city section", async () => {
    const { body } = await json("/v1/home/city?city=Mumbai");
    expect(Object.keys(body).sort()).toEqual(["city", "location"]);
  });
});

describe("catalog contracts", () => {
  const cases: Array<[string, z.ZodType]> = [
    ["/v1/search/songs?q=anirudh&limit=5", z.object({ items: z.array(Song) })],
    ["/v1/search/albums?q=anirudh", z.object({ items: z.array(Album) })],
    ["/v1/search/artists?q=anirudh", z.object({ items: z.array(Artist) })],
    ["/v1/search/playlists?q=tamil", z.object({ items: z.array(Playlist) })],
    [
      "/v1/search?q=anirudh",
      z.object({ top: z.array(Card), songs: z.array(Card), albums: z.array(Card), artists: z.array(Card), playlists: z.array(Card) }),
    ],
    ["/v1/songs/qbQ0IFxj", z.object({ songs: z.array(Song).min(1) })],
    ["/v1/albums/58371014", Album],
    ["/v1/albums/kArqawD7cKk_", Album],
    ["/v1/playlists/1170578779", z.object({ playlist: Playlist })],
    ["/v1/artists/455663", Artist],
    ["/v1/artists/455663/songs", z.object({ items: z.array(Song) })],
    ["/v1/artists/455663/albums", z.object({ items: z.array(Album) })],
    ["/v1/trending?lang=tamil", z.array(Card)],
    ["/v1/top-searches", Section],
    ["/v1/charts?city=Chennai", Section],
    ["/v1/resolve?token=AQo6AT12T1k&type=song", Song],
  ];
  for (const [path, schema] of cases) {
    it(`GET ${path} → 200, schema-valid, no media fields`, async () => {
      const { res, body, text } = await json(path);
      expect(res.status).toBe(200);
      expect(schema.safeParse(body).success, JSON.stringify(schema.safeParse(body).error?.issues.slice(0, 2))).toBe(true);
      expect(text).not.toMatch(FORBIDDEN);
    });
  }

  it("album and playlist pages make one upstream call (no server-side loops)", async () => {
    seen.length = 0;
    await get("/v1/playlists/1170578779?limit=10");
    expect(seen.filter((s) => s.call === "playlist.getDetails")).toHaveLength(1);
  });

  it("search is paginated with one upstream call", async () => {
    seen.length = 0;
    await get("/v1/search/songs?q=anirudh&page=2&limit=10");
    const calls = seen.filter((s) => s.call === "search.getResults");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params.get("p")).toBe("2");
    expect(calls[0]?.params.get("n")).toBe("10");
  });
});

describe("radio + suggestions", () => {
  it("suggestions fall back to a station and drop the seed song", async () => {
    const seed = fx("search-songs").results[0].id;
    const { body, text } = await json(`/v1/songs/${seed}/suggestions?limit=5`);
    expect(z.array(Song).safeParse(body).success).toBe(true);
    expect(body.length).toBe(2);
    expect(body.map((s: { id: string }) => s.id)).not.toContain(seed);
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("artist radio plays in the listener's languages: L cookie on create and on every batch", async () => {
    const res = await app.request("/v1/radio/stations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "artist", name: "A.R. Rahman", artistId: "456269", lang: "tamil,english" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stationId).toBe("st-1~L~tamil.english");
    const create = seen.find((s) => s.call === "webradio.createArtistStation");
    expect(create?.params.get("language")).toBe("tamil");
    expect(decodeURIComponent(create?.cookie ?? "")).toContain("L=tamil,english");
    // Later batches use the tagged id: raw id upstream, same language cookie.
    seen.length = 0;
    const more = await app.request(`/v1/radio/${encodeURIComponent(body.stationId)}/songs?limit=5&next=1`);
    expect(more.status).toBe(200);
    const get = seen.find((s) => s.call === "webradio.getSong");
    expect(get?.params.get("stationid")).toBe("st-1");
    expect(decodeURIComponent(get?.cookie ?? "")).toContain("L=tamil,english");
  });

  it("song radio keeps an untagged id and sends no language cookie", async () => {
    const res = await app.request("/v1/radio/stations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "song", songId: "qbQ0IFxj" }),
    });
    expect((await res.json()).stationId).toBe("st-1");
    expect(seen.find((s) => s.call === "webradio.getSong")?.cookie ?? "").not.toContain("L=");
  });

  it("POST /v1/radio/stations returns stationId + songs with the seed first", async () => {
    const seed = "qbQ0IFxj";
    const res = await app.request("/v1/radio/stations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "song", songId: seed }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.stationId).toBe("st-1");
    expect(body.songs[0].id).toBe(seed);
    expect(JSON.stringify(body)).not.toMatch(FORBIDDEN);
    const create = seen.find((s) => s.call === "webradio.createEntityStation");
    expect(create?.params.get("entity_id")).toBe(JSON.stringify([seed]));
  });

  it("rejects an unknown station type and bad bodies", async () => {
    const res = await app.request("/v1/radio/stations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "evil" }),
    });
    expect(res.status).toBe(400);
  });

  it("GET /v1/radio/:id/songs normalises the keyed shape and is not cached", async () => {
    const res = await get("/v1/radio/st-1/songs?limit=3&next=1");
    const body = await res.json();
    expect(body.songs).toHaveLength(3);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("safety", () => {
  it("rejects bad ids and params with problem+json", async () => {
    const r = await get("/v1/songs/bad!id");
    expect(r.status).toBe(400);
    expect(r.headers.get("content-type")).toContain("application/problem+json");
    expect((await r.json()).requestId).toBeTruthy();
    expect((await get("/v1/search/songs?q=x&limit=500")).status).toBe(400);
    expect((await get(`/v1/songs/${Array.from({ length: 21 }, (_, i) => `a${i}`).join(",")}`)).status).toBe(400);
  });

  it("has no generic proxy: /otherDetails is gone, unknown sections are 404", async () => {
    expect((await get("/otherDetails/x/webapi.getLaunchData/y")).status).toBe(404);
    expect((await get("/v1/sections/webapi.getLaunchData")).status).toBe(404);
    expect((await get("/v1/sections/song.generateAuthToken")).status).toBe(404);
  });

  it("no media route exists", async () => {
    expect((await get("/mediaURL/abc/def")).status).toBe(404);
    expect((await get("/v1/songs/qbQ0IFxj/media")).status).toBe(404);
  });

  it("/v1/geo never returns an IP", async () => {
    const { text } = await json("/v1/geo?city=Pune", { "x-real-ip": "49.206.118.191", "x-forwarded-for": "49.206.118.191" });
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(text).not.toContain(EGRESS);
  });

  it("every response carries x-request-id and server-timing", async () => {
    const r = await get("/health");
    expect(r.headers.get("x-request-id")).toBeTruthy();
    expect(r.headers.get("server-timing")).toContain("cache;desc=");
  });

  it("CORS: allowlisted origin gets headers, others do not", async () => {
    process.env.CORS_ORIGINS = "https://tunetrek-frontend.vercel.app,http://localhost:5173";
    const ok = await get("/health", { origin: "http://localhost:5173" });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await get("/health", { origin: "https://evil.example" });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    delete process.env.CORS_ORIGINS;
  });

  it("CORS preflight allows every method the API uses (PUT saves languages, passwords, playlist order)", async () => {
    process.env.CORS_ORIGINS = "https://tunetrek-frontend.vercel.app";
    const spec = await (await get("/openapi.json")).json();
    const used = new Set<string>();
    for (const ops of Object.values(spec.paths) as Record<string, unknown>[]) for (const m of Object.keys(ops)) used.add(m.toUpperCase());
    expect(used.has("PUT")).toBe(true);
    const r = await app.request("/v1/me/preferences", {
      method: "OPTIONS",
      headers: { origin: "https://tunetrek-frontend.vercel.app", "access-control-request-method": "PUT" },
    });
    expect(r.status).toBe(204);
    const allowed = (r.headers.get("access-control-allow-methods") ?? "").split(",");
    for (const m of used) expect(allowed).toContain(m);
    delete process.env.CORS_ORIGINS;
  });

  it("rate limits per client IP with 429 problem+json", async () => {
    process.env.RATE_LIMIT_PER_MIN = "3";
    const hs = { "x-real-ip": "10.9.9.9" };
    for (let i = 0; i < 3; i++) expect((await get("/v1/geo", hs)).status).toBe(200);
    const r = await get("/v1/geo", hs);
    expect(r.status).toBe(429);
    expect(r.headers.get("content-type")).toContain("problem+json");
    process.env.RATE_LIMIT_PER_MIN = "100000";
  });

  it("serves /openapi.json and /docs", async () => {
    const o = await json("/openapi.json");
    expect(Object.keys(o.body.paths)).toEqual(expect.arrayContaining(["/v1/home", "/v1/search", "/v1/songs/{id}", "/v1/radio/stations"]));
    expect((await get("/docs")).status).toBe(200);
  });
});
