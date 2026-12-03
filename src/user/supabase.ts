import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "../env.js";
import { HttpError } from "../services/errors.js";

// supabase-js is loaded lazily so the music path keeps a small cold start.
export async function userClient(accessToken?: string): Promise<SupabaseClient> {
  const e = env();
  if (!e.SUPABASE_URL || !e.SUPABASE_ANON_KEY) throw new HttpError(503, "User features are not configured", "Service Unavailable");
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(e.SUPABASE_URL, e.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(accessToken ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } } : {}),
  });
}

/** Snapshots stored in the DB must never carry media/stream fields. */
const MEDIA_KEY = /(encrypted_media_url|media_preview_url|vlink|rights|encrypted_drm|_media_)/i;
export function stripMedia<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripMedia) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !MEDIA_KEY.test(k))
        .map(([k, x]) => [k, stripMedia(x)]),
    ) as T;
  }
  return v;
}
