import { z } from "@hono/zod-openapi";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { Section } from "../../src/schemas/index.js";
import { EGRESS, seen, server, trustIp } from "../helpers.js";

const app = createApp();
const get = (path: string) => app.request(path);
const Related = z.object({ sections: z.array(Section) });
const MEDIA = /media_url|encrypted_media|vlink/;

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  seen.length = 0;
  trustIp(EGRESS);
});

describe("GET /v1/{albums,playlists,songs}/{id}/related", () => {
  it("album: reco, trending, same-year and artists rows in one response", async () => {
    const res = await get("/v1/albums/58371014/related");
    expect(res.status).toBe(200);
    const body = Related.parse(await res.json());
    const keys = body.sections.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(["reco", "trending", "sameYear", "artists"]));
    expect(body.sections.map((s) => s.position)).toEqual(body.sections.map((_, i) => i + 1));
    expect(res.headers.get("cache-control")).toMatch(/^public, s-maxage=21600, stale-while-revalidate=86400/);
    expect(JSON.stringify(body)).not.toMatch(MEDIA);
  });

  it("only calls allowlisted modules with server-derived params (no client-supplied __call)", async () => {
    await get("/v1/albums/58371014/related");
    const calls = new Set(seen.map((s) => s.call));
    for (const c of calls) {
      expect(["content.getAlbumDetails", "reco.getAlbumReco", "content.getTrending", "search.topAlbumsoftheYear"]).toContain(c);
    }
    expect(seen.find((s) => s.call === "reco.getAlbumReco")?.params.get("albumid")).toBe("58371014");
  });

  it("playlist: related + trending; CDN-cacheable only with lang in the URL", async () => {
    const a = await get("/v1/playlists/1170578779/related?lang=tamil");
    expect(a.status).toBe(200);
    expect(Related.parse(await a.json()).sections.map((s) => s.key)).toContain("reco");
    expect(a.headers.get("cache-control")).toMatch(/^public/);
    const b = await get("/v1/playlists/1170578779/related");
    expect(b.headers.get("cache-control")).toBe("private, no-store");
  });

  it("song: reco falls back to a radio station when reco.getreco is empty", async () => {
    // reco.getreco is mocked empty → suggestions come from the station; other rows still present.
    const res = await get("/v1/songs/qbQ0IFxj/related");
    expect(res.status).toBe(200);
    const body = Related.parse(await res.json());
    const keys = body.sections.map((s) => s.key);
    expect(keys[0]).toBe("reco");
    expect(keys).toEqual(expect.arrayContaining(["sameArtists", "artists"]));
    expect(body.sections.map((s) => s.position)).toEqual(body.sections.map((_, i) => i + 1));
  });

  it("rejects ids that are not ids", async () => {
    expect((await get("/v1/albums/..%2F..%2Fetc/related")).status).toBe(400);
  });
});

describe("GET /v1/stream", () => {
  it("is public, validates ids, and catalog routes still carry no media fields", async () => {
    expect((await get("/v1/stream?ids=a/b")).status).toBe(400);
    const res = await get("/v1/stream?ids=qbQ0IFxj");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { streams: unknown[]; missing: string[] };
    expect(Array.isArray(body.streams)).toBe(true);
    const song = await (await get("/v1/songs/qbQ0IFxj")).text();
    expect(song).not.toMatch(/encrypted_media_url|"urls"/);
  });
});
