import type { MiddlewareHandler } from "hono";
import { HttpError } from "../services/errors.js";
import { userClient } from "./supabase.js";

export type UserVars = { userId: string; sb: Awaited<ReturnType<typeof userClient>> };

/** The user id comes from the verified Supabase access token, never from the URL or body. */
export const requireUser: MiddlewareHandler = async (c, next) => {
  const m = c.req.header("authorization")?.match(/^Bearer (.+)$/i);
  if (!m) throw new HttpError(401, "Missing bearer token", "Unauthorized");
  const sb = await userClient(m[1]);
  const { data, error } = await sb.auth.getUser(m[1]);
  if (error || !data.user) throw new HttpError(401, "Invalid or expired token", "Unauthorized");
  c.set("userId", data.user.id);
  c.set("sb", sb);
  c.header("cache-control", "private, no-store");
  await next();
};
