import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { LRUCache } from "lru-cache";
import { HttpError } from "../services/errors.js";
import { userClient } from "./supabase.js";

export type UserVars = { userId: string; sb: Awaited<ReturnType<typeof userClient>> };

// Verified tokens are remembered (by hash) for up to 5 minutes and never past their own expiry,
// so signed-in requests skip the Supabase round trip. A revoked token can live at most 5 minutes.
const verified = new LRUCache<string, string>({ max: 5000, ttl: 5 * 60 * 1000 });
const tokenExp = (jwt: string): number | null => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
};

/** The user id comes from the verified Supabase access token, never from the URL or body. */
export const requireUser: MiddlewareHandler = async (c, next) => {
  const m = c.req.header("authorization")?.match(/^Bearer (.+)$/i);
  if (!m) throw new HttpError(401, "Missing bearer token", "Unauthorized");
  const token = m[1] as string;
  const sb = await userClient(token);
  const h = createHash("sha256").update(token).digest("hex");
  let userId = verified.get(h);
  if (!userId) {
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data.user) throw new HttpError(401, "Invalid or expired token", "Unauthorized");
    userId = data.user.id;
    const exp = tokenExp(token);
    const ttl = exp ? Math.min(exp - Date.now(), 5 * 60 * 1000) : 0;
    if (ttl > 1000) verified.set(h, userId, { ttl });
  }
  c.set("userId", userId);
  c.set("sb", sb);
  c.header("cache-control", "private, no-store");
  await next();
};
