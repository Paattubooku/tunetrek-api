import { OpenAPIHono, z } from "@hono/zod-openapi";
import { cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
import { CALLS, SECTION_SOURCES } from "../saavn/endpoints.js";
import { normalizeCard } from "../saavn/normalize/card.js";
import { Section, Song } from "../schemas/index.js";
import { HttpError } from "../services/errors.js";
import { getHome, HOME_TTL } from "../services/home.js";
import { getStationSongs, startStation } from "../services/radio.js";
import { type AppEnv, GeoQuery, geoFor, IdSchema, jsonRoute, send } from "./util.js";

export const radioRoutes = new OpenAPIHono<AppEnv>();
void CALLS;

radioRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/radio/featured",
    tags: ["Radio"],
    summary: "Featured radio stations (from launch data)",
    request: { query: z.object(GeoQuery) },
    schema: Section.nullable(),
  }),
  async (c) => {
    const { geo, langs, cdn } = geoFor(c, c.req.valid("query"));
    const r = await getHome(geo, langs);
    return send(c, { ...r, value: r.value.sections.find((s) => s.key === "radio") ?? null }, HOME_TTL, cdn);
  },
);

const stationId = z.string().regex(/^[A-Za-z0-9_,~^.-]{1,240}$/);

radioRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/radio/{stationId}/songs",
    tags: ["Radio"],
    summary: "Next batch of songs for a station",
    request: {
      params: z.object({ stationId }),
      query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), next: z.enum(["0", "1"]).default("0") }),
    },
    schema: z.object({ stationId: z.string(), songs: z.array(Song) }),
  }),
  async (c) => {
    const { stationId: id } = c.req.valid("param");
    const q = c.req.valid("query");
    const songs = await getStationSongs(id, q.limit, q.next === "1" ? 1 : 0);
    c.header("cache-control", "no-store");
    return c.json({ stationId: id, songs }, 200);
  },
);

const body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("song"), songId: IdSchema }),
  z.object({ type: z.literal("pid"), pid: z.string().min(1).max(160) }),
  z.object({
    type: z.literal("artist"),
    name: z.string().min(1).max(100),
    artistId: IdSchema.optional(),
    lang: z.string().max(60).optional(),
  }),
  z.object({ type: z.literal("featured"), name: z.string().min(1).max(100), lang: z.string().max(60).optional() }),
]);

radioRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/radio/stations",
    tags: ["Radio"],
    summary: "Create a station and return its first songs",
    request: { body: { content: { "application/json": { schema: body } }, required: true } },
    schema: z.object({ stationId: z.string(), songs: z.array(Song) }),
  }),
  async (c) => {
    const res = await startStation(c.req.valid("json"));
    c.header("cache-control", "no-store");
    return c.json(res, 200);
  },
);

// Replaces the old open /otherDetails proxy: only allowlisted `source` values, params from the query.
radioRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/sections/{source}",
    tags: ["Sections"],
    summary: "Allowlisted module sources (view-more data)",
    request: {
      params: z.object({ source: z.string().regex(/^[A-Za-z.]{1,60}$/) }),
      query: z.object({
        id: IdSchema.optional(),
        p: z.coerce.number().int().min(0).max(100).default(1),
        n: z.coerce.number().int().min(1).max(50).default(20),
      }),
    },
    schema: z.object({ source: z.string(), items: z.array(z.any()) }),
  }),
  async (c) => {
    const { source } = c.req.valid("param");
    if (!SECTION_SOURCES.has(source)) throw new HttpError(404, `Unknown section source: ${source}`, "Not Found");
    const q = c.req.valid("query");
    const r = await cached(`v2:section:${source}:${q.id ?? ""}:${q.p}:${q.n}`, 3600, async () => {
      const raw = (
        await saavnFetch<Record<string, any>>(source, { ...(q.id ? { artistId: q.id, albumid: q.id, listid: q.id } : {}), p: q.p, n: q.n })
      ).data;
      const arr = Array.isArray(raw)
        ? raw
        : ((Object.values(raw).find((v) => Array.isArray(v)) as Record<string, any>[] | undefined) ?? []);
      return { source, items: arr.filter((x) => x?.id).map(normalizeCard) };
    });
    return send(c, r, 3600);
  },
);
