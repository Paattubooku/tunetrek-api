import { Redis } from "@upstash/redis";
import type { MiddlewareHandler } from "hono";
import { env } from "../env.js";
import { saavnTiming } from "../timing.js";
import { problem } from "./errors.js";

export type AppVars = { requestId: string; timing: { saavnMs: number; cache: string } };

export const requestId: MiddlewareHandler = async (c, next) => {
  const id = c.req.header("x-request-id") ?? crypto.randomUUID();
  c.set("requestId", id);
  c.set("timing", { saavnMs: 0, cache: "miss" });
  const t0 = Date.now();
  const store = { ms: 0, calls: 0 };
  await saavnTiming.run(store, next);
  const t = c.get("timing") as AppVars["timing"];
  t.saavnMs = store.ms;
  c.res.headers.set("x-request-id", id);
  c.res.headers.set("server-timing", `total;dur=${Date.now() - t0}, saavn;dur=${t.saavnMs}, cache;desc=${t.cache}`);
  console.log(
    JSON.stringify({
      requestId: id,
      route: c.req.routePath,
      status: c.res.status,
      durMs: Date.now() - t0,
      cache: t.cache,
      saavnCalls: store.calls,
      saavnDurMs: store.ms,
    }),
  );
};

export function allowed(origin: string): boolean {
  const e = env();
  const list = (e.CORS_ORIGINS ?? "http://localhost:5173")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    // A local dev server may call previews, never production.
    .filter((o) => e.VERCEL_ENV !== "production" || !/^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(o));
  return list.some(
    (o) =>
      o === origin ||
      (o.includes("*") && new RegExp(`^${o.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[a-z0-9-]+")}$`).test(origin)),
  );
}

export const cors: MiddlewareHandler = async (c, next) => {
  const origin = c.req.header("origin");
  const ok = origin && allowed(origin);
  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: ok
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
            "access-control-allow-headers": "authorization,content-type",
            "access-control-max-age": "86400",
            vary: "Origin",
          }
        : { vary: "Origin" },
    });
  }
  await next();
  c.res.headers.append("vary", "Origin");
  if (ok) c.res.headers.set("access-control-allow-origin", origin);
};

/** Vercel sets x-real-ip; the first x-forwarded-for hop is the client. Never logged or returned. */
const clientIp = (h: (n: string) => string | undefined) => h("x-real-ip") ?? h("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";

// In-memory sliding window per instance (free: no Redis commands). PRD §3.1 allows this.
const hits = new Map<string, number[]>();
export const rateLimit: MiddlewareHandler = async (c, next) => {
  const max = env().RATE_LIMIT_PER_MIN;
  const ip = clientIp((k) => c.req.header(k));
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= max) {
    c.header("retry-after", "30");
    return problem(c, 429, "Too Many Requests", "Rate limit exceeded");
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t > 60_000)) hits.delete(k);
  await next();
};
export const _resetRateLimitForTests = () => hits.clear();

/** Baseline headers for a JSON API. The /docs page loads its viewer from a CDN, so it skips the CSP. */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "no-referrer");
  h.set("x-frame-options", "DENY");
  if (c.req.path !== "/docs") h.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
};

// Auth routes get a much stricter per-IP limit. With Upstash configured it is shared by every
// instance (2 commands per attempt; auth traffic is tiny); otherwise each instance counts alone.
let limiterRedis: Redis | null | undefined;
const sharedStore = (): Redis | null => {
  if (limiterRedis !== undefined) return limiterRedis;
  const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = env();
  limiterRedis = url && token ? new Redis({ url, token }) : null;
  return limiterRedis;
};
const authHits = new Map<string, number[]>();

async function countHit(key: string, windowSec: number): Promise<number> {
  const r = sharedStore();
  if (r) {
    try {
      const bucket = `rl:${key}:${Math.floor(Date.now() / (windowSec * 1000))}`;
      const [n] = await r.pipeline().incr(bucket).expire(bucket, windowSec).exec<[number, number]>();
      return n;
    } catch {
      // Redis down: fall back to this instance's own count rather than blocking sign-ins.
    }
  }
  const now = Date.now();
  const recent = (authHits.get(key) ?? []).filter((t) => now - t < windowSec * 1000);
  recent.push(now);
  authHits.set(key, recent);
  if (authHits.size > 5000) for (const [k, v] of authHits) if (v.every((t) => now - t > windowSec * 1000)) authHits.delete(k);
  return recent.length;
}

/** `max` requests per `windowSec` per client IP for one auth action. */
export const authRateLimit =
  (action: string, max: number, windowSec = 60): MiddlewareHandler =>
  async (c, next) => {
    const n = await countHit(`${action}:${clientIp((k) => c.req.header(k))}`, windowSec);
    if (n > max) {
      c.header("retry-after", String(windowSec));
      return problem(c, 429, "Too Many Requests", "Too many attempts. Wait a minute and try again.");
    }
    await next();
  };
export const _resetAuthLimitForTests = () => {
  authHits.clear();
  limiterRedis = undefined;
};
