import { createRoute, type RouteConfig, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { Cached } from "../cache/index.js";
import { env } from "../env.js";
import { resolveGeo, resolveLanguages } from "../geo/context.js";
import type { AppVars } from "../middleware/core.js";
import { Problem } from "../schemas/index.js";

export type AppEnv = { Variables: AppVars };
export const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_,~^-]{1,64}$/, "invalid id")
  .openapi({ example: "qbQ0IFxj" });
export const LangQuery = z
  .string()
  .optional()
  .openapi({ example: "tamil,english", description: "Comma list, max 5. Always overrides state defaults." });
export const PageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};
export const GeoQuery = {
  city: z.string().max(60).optional().openapi({ example: "Hyderabad" }),
  state: z.string().max(40).optional().openapi({ example: "TG" }),
  lang: LangQuery,
};

const problemContent = { "application/problem+json": { schema: Problem } };

type ReqCfg = NonNullable<RouteConfig["request"]>;
export function jsonRoute<S extends z.ZodType, R extends ReqCfg = Record<string, never>, P extends string = string>(def: {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: P;
  tags: string[];
  summary: string;
  request?: R;
  schema: S;
}) {
  return createRoute({
    method: def.method,
    path: def.path,
    tags: def.tags,
    summary: def.summary,
    request: (def.request ?? {}) as R,
    responses: {
      200: { description: "OK", content: { "application/json": { schema: def.schema } } },
      400: { description: "Bad request", content: problemContent },
      404: { description: "Not found", content: problemContent },
      429: { description: "Rate limited", content: problemContent },
      502: { description: "Upstream failure", content: problemContent },
    },
  });
}

/** Send a cached result with CDN headers. cdn=false → private, no-store (header-located responses). */
export function send<T>(c: Context<AppEnv>, r: Cached<T>, ttlSec: number, cdn = true) {
  const t = c.get("timing");
  t.cache = r.status;
  // Long SWR/SIE windows: after the first request the CDN answers instantly with the last copy and
  // refreshes it in the background; if JioSaavn is down, users still get the last good copy.
  c.header(
    "cache-control",
    cdn ? `public, s-maxage=${ttlSec}, stale-while-revalidate=${Math.max(ttlSec, 86400)}, stale-if-error=86400` : "private, no-store",
  );
  const body =
    r.warning && r.value && typeof r.value === "object" && !Array.isArray(r.value) ? { ...r.value, warning: r.warning } : r.value;
  if (r.warning) c.header("warning", `110 - "${r.warning}"`);
  return c.json(body as never, 200);
}

export function geoFor(c: Context<AppEnv>, q: { city?: string | undefined; state?: string | undefined; lang?: string | undefined }) {
  const e = env();
  const geo = resolveGeo({
    query: { city: q.city, state: q.state },
    header: (n) => c.req.header(n),
    defaults: { city: e.DEFAULT_CITY, stateCode: e.DEFAULT_STATE_CODE, pin: e.DEFAULT_PIN },
  });
  return { geo, langs: resolveLanguages(q.lang, geo), cdn: geo.source === "query" };
}
