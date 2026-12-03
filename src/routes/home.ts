import { OpenAPIHono, z } from "@hono/zod-openapi";
import { env } from "../env.js";
import { stateName } from "../geo/regions-in.js";
import { Card, Home, Section } from "../schemas/index.js";
import { getTopSearches, getTrending } from "../services/catalog.js";
import { getHome, HOME_TTL } from "../services/home.js";
import { type AppEnv, GeoQuery, geoFor, jsonRoute, send } from "./util.js";

export const homeRoutes = new OpenAPIHono<AppEnv>();
const q = z.object(GeoQuery);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/home",
    tags: ["Home"],
    summary: "Home feed personalised by city",
    request: { query: q },
    schema: Home,
  }),
  async (c) => {
    const { geo, langs, cdn } = geoFor(c, c.req.valid("query"));
    return send(c, await getHome(geo, langs), HOME_TTL, cdn);
  },
);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/home/city",
    tags: ["Home"],
    summary: "Only the 'What's Hot In <city>' section",
    request: { query: q.extend({ limit: z.coerce.number().int().min(1).max(50).optional() }) },
    schema: z.object({ location: Home.shape.location, city: Section.nullable() }),
  }),
  async (c) => {
    const query = c.req.valid("query");
    const { geo, langs, cdn } = geoFor(c, query);
    const r = await getHome(geo, langs);
    const city = r.value.city && query.limit ? { ...r.value.city, items: r.value.city.items.slice(0, query.limit) } : r.value.city;
    return send(c, { ...r, value: { location: r.value.location, city } }, HOME_TTL, cdn);
  },
);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/charts",
    tags: ["Home"],
    summary: "Top charts (from launch data)",
    request: { query: q },
    schema: Section.nullable(),
  }),
  async (c) => {
    const { geo, langs, cdn } = geoFor(c, c.req.valid("query"));
    const r = await getHome(geo, langs);
    return send(c, { ...r, value: r.value.sections.find((s) => s.key === "charts") ?? null }, HOME_TTL, cdn);
  },
);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/trending",
    tags: ["Home"],
    summary: "Trending songs",
    request: { query: z.object({ lang: GeoQuery.lang, city: GeoQuery.city, state: GeoQuery.state }) },
    schema: z.array(Card),
  }),
  async (c) => {
    const { langs } = geoFor(c, c.req.valid("query"));
    return send(c, await getTrending(langs), 15 * 60, true);
  },
);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/top-searches",
    tags: ["Home"],
    summary: "Top searches (in the given languages)",
    request: { query: z.object({ lang: GeoQuery.lang, city: GeoQuery.city, state: GeoQuery.state }) },
    schema: Section,
  }),
  async (c) => {
    const { langs } = geoFor(c, c.req.valid("query"));
    return send(c, await getTopSearches(langs), 30 * 60, true);
  },
);

homeRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/geo",
    tags: ["Meta"],
    summary: "Resolved location (never returns an IP)",
    request: { query: z.object({ city: GeoQuery.city, state: GeoQuery.state }) },
    schema: z.object({
      city: z.string(),
      state: z.string(),
      stateCode: z.string(),
      country: z.string(),
      source: z.enum(["query", "headers", "default"]),
    }),
  }),
  (c) => {
    const { geo } = geoFor(c, c.req.valid("query"));
    c.header("cache-control", "private, no-store");
    return c.json(
      {
        city: geo.city,
        state: geo.state || stateName(geo.stateCode) || "",
        stateCode: geo.stateCode,
        country: geo.countryCode,
        source: geo.source,
      },
      200,
    );
  },
);

void env;
