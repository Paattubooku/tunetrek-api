import { OpenAPIHono, z } from "@hono/zod-openapi";
import { env } from "../env.js";
import { allowed as originAllowed } from "../middleware/core.js";
import { HttpError } from "../services/errors.js";
import { getStreams } from "../services/stream.js";
import { requireUser, type UserVars } from "../user/auth.js";
import { stripMedia, userClient } from "../user/supabase.js";
import { type AppEnv, jsonRoute } from "./util.js";

type UEnv = { Variables: AppEnv["Variables"] & UserVars };
export const userRoutes = new OpenAPIHono<UEnv>();
export const publicUserRoutes = new OpenAPIHono<AppEnv>();

const Item = z.record(z.string(), z.unknown());
const SongId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const ItemType = z.enum(["song", "album", "playlist", "artist"]);
const Uuid = z.string().uuid();
const Ok = z.object({ ok: z.literal(true) });

const fail = (error: { message: string; code?: string } | null, what: string) => {
  if (!error) return;
  if (error.code === "23505") throw new HttpError(409, `${what} already exists`, "Conflict");
  throw new HttpError(502, `${what}: ${error.message}`, "Bad Gateway");
};

// ---------- public: login + db keep-alive ----------
publicUserRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/auth/login",
    tags: ["Auth"],
    summary: "Login with username or email; returns a Supabase session",
    request: {
      body: {
        content: {
          "application/json": { schema: z.object({ identifier: z.string().min(3).max(254), password: z.string().min(6).max(200) }) },
        },
        required: true,
      },
    },
    schema: z.object({ session: z.record(z.string(), z.unknown()) }),
  }),
  async (c) => {
    const e = env();
    if (!e.SUPABASE_URL || !e.SUPABASE_ANON_KEY) throw new HttpError(503, "User features are not configured", "Service Unavailable");
    const res = await fetch(`${e.SUPABASE_URL}/functions/v1/username-login`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${e.SUPABASE_ANON_KEY}` },
      body: JSON.stringify(c.req.valid("json")),
      signal: AbortSignal.timeout(8000),
    });
    c.header("cache-control", "no-store");
    if (res.status === 401) throw new HttpError(401, "Invalid credentials", "Unauthorized");
    if (!res.ok) throw new HttpError(502, "Login service failed", "Bad Gateway");
    return c.json((await res.json()) as { session: Record<string, unknown> }, 200);
  },
);

// ---------- public: sign-up, password reset, token refresh ----------
const Username = z.string().regex(/^[A-Za-z0-9_.]{3,30}$/, "3-30 letters, numbers, _ or .");
const Email = z.string().email().max(254);
const Password = z.string().min(8).max(200);
const Session = z.object({ session: z.record(z.string(), z.unknown()) });

/** Only redirect to our own frontends (CORS allowlist); Supabase also checks its own allowlist. */
const safeRedirect = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  try {
    return originAllowed(new URL(url).origin) ? url : undefined;
  } catch {
    return undefined;
  }
};

publicUserRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/auth/username-available",
    tags: ["Auth"],
    summary: "Is this username free? (for the sign-up form)",
    request: { query: z.object({ username: z.string().max(30) }) },
    schema: z.object({ username: z.string(), available: z.boolean() }),
  }),
  async (c) => {
    const { username } = c.req.valid("query");
    const sb = await userClient();
    const { data, error } = await sb.rpc("username_available", { p_username: username });
    fail(error, "username check");
    c.header("cache-control", "no-store");
    return c.json({ username, available: data === true }, 200);
  },
);

publicUserRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/auth/register",
    tags: ["Auth"],
    summary: "Create an account (username + email + password). Sends a confirmation e-mail",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({ username: Username, email: Email, password: Password, redirectTo: z.string().url().optional() }),
          },
        },
        required: true,
      },
    },
    schema: z.object({
      userId: z.string().nullable(),
      needsConfirmation: z.boolean(),
      session: z.record(z.string(), z.unknown()).nullable(),
    }),
  }),
  async (c) => {
    const b = c.req.valid("json");
    const sb = await userClient();
    c.header("cache-control", "no-store");
    const avail = await sb.rpc("username_available", { p_username: b.username });
    if (avail.data === false) throw new HttpError(409, "Username is taken", "Conflict");
    const redirect = safeRedirect(b.redirectTo);
    const { data, error } = await sb.auth.signUp({
      email: b.email,
      password: b.password,
      options: { data: { username: b.username }, ...(redirect ? { emailRedirectTo: redirect } : {}) },
    });
    if (error) {
      // The profile trigger rejects a username taken in a race; Supabase reports it as a DB error.
      if (/database error/i.test(error.message)) throw new HttpError(409, "Username is taken", "Conflict");
      throw new HttpError(error.status === 429 ? 429 : 400, error.message, error.status === 429 ? "Too Many Requests" : "Bad Request");
    }
    return c.json(
      {
        userId: data.user?.id ?? null,
        needsConfirmation: !data.session,
        session: (data.session as unknown as Record<string, unknown>) ?? null,
      },
      200,
    );
  },
);

publicUserRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/auth/forgot-password",
    tags: ["Auth"],
    summary: "E-mail a password-reset link. Always answers ok (no account enumeration)",
    request: {
      body: {
        content: { "application/json": { schema: z.object({ email: Email, redirectTo: z.string().url().optional() }) } },
        required: true,
      },
    },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const sb = await userClient();
    const redirect = safeRedirect(b.redirectTo);
    await sb.auth.resetPasswordForEmail(b.email, redirect ? { redirectTo: redirect } : undefined);
    c.header("cache-control", "no-store");
    return c.json({ ok: true as const }, 200);
  },
);

publicUserRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/auth/refresh",
    tags: ["Auth"],
    summary: "Exchange a refresh token for a new session",
    request: {
      body: { content: { "application/json": { schema: z.object({ refreshToken: z.string().min(10).max(2000) }) } }, required: true },
    },
    schema: Session,
  }),
  async (c) => {
    const sb = await userClient();
    const { data, error } = await sb.auth.refreshSession({ refresh_token: c.req.valid("json").refreshToken });
    c.header("cache-control", "no-store");
    if (error || !data.session) throw new HttpError(401, "Invalid or expired refresh token", "Unauthorized");
    return c.json({ session: data.session as unknown as Record<string, unknown> }, 200);
  },
);

publicUserRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/auth/logout",
    tags: ["Auth"],
    summary: "Revoke the bearer token's session (refresh tokens stop working)",
    schema: Ok,
  }),
  async (c) => {
    const e = env();
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    c.header("cache-control", "no-store");
    if (token && e.SUPABASE_URL && e.SUPABASE_ANON_KEY) {
      await fetch(`${e.SUPABASE_URL}/auth/v1/logout`, {
        method: "POST",
        headers: { apikey: e.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }
    return c.json({ ok: true as const }, 200);
  },
);

publicUserRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/health/db",
    tags: ["Meta"],
    summary: "Runs one cheap query (keeps the free Supabase project awake)",
    schema: z.object({ ok: z.boolean() }),
  }),
  async (c) => {
    const sb = await userClient();
    const { error } = await sb.rpc("ping");
    c.header("cache-control", "no-store");
    if (error) throw new HttpError(503, "Database unreachable", "Service Unavailable");
    return c.json({ ok: true }, 200);
  },
);

// ---------- authenticated ----------
userRoutes.use("/v1/me/*", requireUser);

userRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/profile",
    tags: ["Me"],
    summary: "My profile",
    schema: z.object({ userId: z.string(), username: z.string().nullable() }),
  }),
  async (c) => {
    const { data, error } = await c.get("sb").from("profiles").select("username").eq("user_id", c.get("userId")).maybeSingle();
    fail(error, "profile");
    return c.json({ userId: c.get("userId"), username: (data?.username as string | undefined) ?? null }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/profile",
    tags: ["Me"],
    summary: "Set my unique username",
    request: {
      body: {
        content: { "application/json": { schema: z.object({ username: z.string().regex(/^[A-Za-z0-9_.]{3,30}$/) }) } },
        required: true,
      },
    },
    schema: z.object({ userId: z.string(), username: z.string() }),
  }),
  async (c) => {
    const { username } = c.req.valid("json");
    const { error } = await c
      .get("sb")
      .from("profiles")
      .upsert({ user_id: c.get("userId"), username }, { onConflict: "user_id" });
    fail(error, "username");
    return c.json({ userId: c.get("userId"), username }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "put",
    path: "/v1/me/password",
    tags: ["Me"],
    summary: "Set a new password (signed in, or with the session from a reset link)",
    request: { body: { content: { "application/json": { schema: z.object({ password: Password }) } }, required: true } },
    schema: Ok,
  }),
  async (c) => {
    const e = env();
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const res = await fetch(`${e.SUPABASE_URL}/auth/v1/user`, {
      method: "PUT",
      headers: { apikey: e.SUPABASE_ANON_KEY ?? "", authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ password: c.req.valid("json").password }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const msg = ((await res.json().catch(() => ({}))) as { msg?: string; message?: string }).msg ?? "Could not update password";
      throw new HttpError(res.status === 422 ? 422 : 400, msg, res.status === 422 ? "Unprocessable Entity" : "Bad Request");
    }
    return c.json({ ok: true as const }, 200);
  },
);

// favorites
userRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/favorites",
    tags: ["Me"],
    summary: "My favourites",
    request: { query: z.object({ type: ItemType.optional() }) },
    schema: z.array(Item),
  }),
  async (c) => {
    let q = c.get("sb").from("favorites").select("item_id,item_type,item,created_at").order("created_at", { ascending: false });
    const type = c.req.valid("query").type;
    if (type) q = q.eq("item_type", type);
    const { data, error } = await q;
    fail(error, "favorites");
    return c.json((data ?? []) as Record<string, unknown>[], 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/favorites",
    tags: ["Me"],
    summary: "Add a favourite",
    request: {
      body: { content: { "application/json": { schema: z.object({ itemId: SongId, type: ItemType, item: Item }) } }, required: true },
    },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const { error } = await c
      .get("sb")
      .from("favorites")
      .upsert(
        { user_id: c.get("userId"), item_id: b.itemId, item_type: b.type, item: stripMedia(b.item) },
        { onConflict: "user_id,item_type,item_id" },
      );
    fail(error, "favorite");
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "delete",
    path: "/v1/me/favorites/{type}/{itemId}",
    tags: ["Me"],
    summary: "Remove a favourite",
    request: { params: z.object({ type: ItemType, itemId: SongId }) },
    schema: Ok,
  }),
  async (c) => {
    const p = c.req.valid("param");
    const { error } = await c.get("sb").from("favorites").delete().eq("item_type", p.type).eq("item_id", p.itemId);
    fail(error, "favorite");
    return c.json({ ok: true as const }, 200);
  },
);

// recently played (keep last 100)
userRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/recent",
    tags: ["Me"],
    summary: "Recently played",
    request: { query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }) },
    schema: z.array(Item),
  }),
  async (c) => {
    const { data, error } = await c
      .get("sb")
      .from("recently_played")
      .select("song_id,item,played_at")
      .order("played_at", { ascending: false })
      .limit(c.req.valid("query").limit);
    fail(error, "recent");
    return c.json((data ?? []) as Record<string, unknown>[], 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/recent",
    tags: ["Me"],
    summary: "Record a play (upsert, keeps last 100)",
    request: { body: { content: { "application/json": { schema: z.object({ songId: SongId, item: Item }) } }, required: true } },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const sb = c.get("sb");
    const { error } = await sb
      .from("recently_played")
      .upsert(
        { user_id: c.get("userId"), song_id: b.songId, item: stripMedia(b.item), played_at: new Date().toISOString() },
        { onConflict: "user_id,song_id" },
      );
    fail(error, "recent");
    const { data: old } = await sb.from("recently_played").select("song_id").order("played_at", { ascending: false }).range(100, 400);
    if (old?.length)
      await sb
        .from("recently_played")
        .delete()
        .in(
          "song_id",
          old.map((r) => r.song_id as string),
        );
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({ method: "delete", path: "/v1/me/recent", tags: ["Me"], summary: "Clear recently played", schema: Ok }),
  async (c) => {
    const { error } = await c.get("sb").from("recently_played").delete().eq("user_id", c.get("userId"));
    fail(error, "recent");
    return c.json({ ok: true as const }, 200);
  },
);

// playlists
const PlaylistRow = z.object({ id: z.string(), name: z.string(), created_at: z.string() }).passthrough();
userRoutes.openapi(
  jsonRoute({ method: "get", path: "/v1/me/playlists", tags: ["Me"], summary: "My playlists", schema: z.array(PlaylistRow) }),
  async (c) => {
    const { data, error } = await c.get("sb").from("user_playlists").select("id,name,created_at").order("created_at", { ascending: false });
    fail(error, "playlists");
    return c.json((data ?? []) as z.infer<typeof PlaylistRow>[], 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/playlists",
    tags: ["Me"],
    summary: "Create a playlist (optionally with songs)",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              name: z.string().min(1).max(100),
              songs: z
                .array(z.object({ songId: SongId, item: Item }))
                .max(500)
                .optional(),
            }),
          },
        },
        required: true,
      },
    },
    schema: PlaylistRow,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const sb = c.get("sb");
    const { data, error } = await sb
      .from("user_playlists")
      .insert({ user_id: c.get("userId"), name: b.name })
      .select("id,name,created_at")
      .single();
    fail(error, "playlist");
    if (b.songs?.length) {
      const rows = b.songs.map((s, i) => ({ playlist_id: data?.id, song_id: s.songId, item: stripMedia(s.item), position: i }));
      fail((await sb.from("user_playlist_items").upsert(rows, { onConflict: "playlist_id,song_id" })).error, "playlist items");
    }
    return c.json(data as z.infer<typeof PlaylistRow>, 200);
  },
);

const pid = z.object({ id: Uuid });
userRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/playlists/{id}",
    tags: ["Me"],
    summary: "A playlist with its songs",
    request: { params: pid },
    schema: z.object({ playlist: PlaylistRow, items: z.array(Item) }),
  }),
  async (c) => {
    const sb = c.get("sb");
    const id = c.req.valid("param").id;
    const { data: pl, error } = await sb.from("user_playlists").select("id,name,created_at").eq("id", id).maybeSingle();
    fail(error, "playlist");
    if (!pl) throw new HttpError(404, "Playlist not found", "Not Found");
    const { data: items } = await sb.from("user_playlist_items").select("song_id,item,position").eq("playlist_id", id).order("position");
    return c.json({ playlist: pl as z.infer<typeof PlaylistRow>, items: (items ?? []) as Record<string, unknown>[] }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "patch",
    path: "/v1/me/playlists/{id}",
    tags: ["Me"],
    summary: "Rename a playlist",
    request: {
      params: pid,
      body: { content: { "application/json": { schema: z.object({ name: z.string().min(1).max(100) }) } }, required: true },
    },
    schema: Ok,
  }),
  async (c) => {
    const { data, error } = await c
      .get("sb")
      .from("user_playlists")
      .update({ name: c.req.valid("json").name })
      .eq("id", c.req.valid("param").id)
      .select("id");
    fail(error, "playlist");
    if (!data?.length) throw new HttpError(404, "Playlist not found", "Not Found");
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "delete",
    path: "/v1/me/playlists/{id}",
    tags: ["Me"],
    summary: "Delete a playlist",
    request: { params: pid },
    schema: Ok,
  }),
  async (c) => {
    fail((await c.get("sb").from("user_playlists").delete().eq("id", c.req.valid("param").id)).error, "playlist");
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/playlists/{id}/items",
    tags: ["Me"],
    summary: "Add a song to a playlist",
    request: {
      params: pid,
      body: { content: { "application/json": { schema: z.object({ songId: SongId, item: Item }) } }, required: true },
    },
    schema: Ok,
  }),
  async (c) => {
    const sb = c.get("sb");
    const id = c.req.valid("param").id;
    const b = c.req.valid("json");
    const { data: pl } = await sb.from("user_playlists").select("id").eq("id", id).maybeSingle();
    if (!pl) throw new HttpError(404, "Playlist not found", "Not Found");
    const { data: last } = await sb
      .from("user_playlist_items")
      .select("position")
      .eq("playlist_id", id)
      .order("position", { ascending: false })
      .limit(1);
    const position = ((last?.[0]?.position as number | undefined) ?? -1) + 1;
    fail(
      (
        await sb
          .from("user_playlist_items")
          .upsert({ playlist_id: id, song_id: b.songId, item: stripMedia(b.item), position }, { onConflict: "playlist_id,song_id" })
      ).error,
      "playlist item",
    );
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "delete",
    path: "/v1/me/playlists/{id}/items/{songId}",
    tags: ["Me"],
    summary: "Remove a song from a playlist",
    request: { params: z.object({ id: Uuid, songId: SongId }) },
    schema: Ok,
  }),
  async (c) => {
    const p = c.req.valid("param");
    fail((await c.get("sb").from("user_playlist_items").delete().eq("playlist_id", p.id).eq("song_id", p.songId)).error, "playlist item");
    return c.json({ ok: true as const }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "put",
    path: "/v1/me/playlists/{id}/order",
    tags: ["Me"],
    summary: "Reorder playlist songs",
    request: {
      params: pid,
      body: { content: { "application/json": { schema: z.object({ songIds: z.array(SongId).max(500) }) } }, required: true },
    },
    schema: Ok,
  }),
  async (c) => {
    const sb = c.get("sb");
    const id = c.req.valid("param").id;
    const ids = c.req.valid("json").songIds;
    for (let i = 0; i < ids.length; i++)
      fail(
        (
          await sb
            .from("user_playlist_items")
            .update({ position: i })
            .eq("playlist_id", id)
            .eq("song_id", ids[i] as string)
        ).error,
        "reorder",
      );
    return c.json({ ok: true as const }, 200);
  },
);

// preferences
const Prefs = z.object({
  languages: z.array(z.string().max(20)).max(5),
  city: z.string().max(60).nullable(),
  state: z.string().max(40).nullable(),
});
userRoutes.openapi(
  jsonRoute({ method: "get", path: "/v1/me/preferences", tags: ["Me"], summary: "Languages and saved city override", schema: Prefs }),
  async (c) => {
    const { data } = await c.get("sb").from("preferences").select("languages,city,state").eq("user_id", c.get("userId")).maybeSingle();
    return c.json((data as z.infer<typeof Prefs> | null) ?? { languages: [], city: null, state: null }, 200);
  },
);

userRoutes.openapi(
  jsonRoute({
    method: "put",
    path: "/v1/me/preferences",
    tags: ["Me"],
    summary: "Save preferences",
    request: { body: { content: { "application/json": { schema: Prefs } }, required: true } },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    fail(
      (
        await c
          .get("sb")
          .from("preferences")
          .upsert({ user_id: c.get("userId"), ...b, updated_at: new Date().toISOString() }, { onConflict: "user_id" })
      ).error,
      "preferences",
    );
    return c.json({ ok: true as const }, 200);
  },
);

// ---------- personal playback (signed-in only; owner decision, docs/decisions/0006-playback.md) ----------
const StreamUrls = z.object({ "96": z.string().optional(), "160": z.string().optional(), "320": z.string().optional() });
const StreamItem = z.object({ id: z.string(), urls: StreamUrls, durationSec: z.number().nullable() });

userRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/stream",
    tags: ["Me"],
    summary: "Stream URLs for up to 20 songs (batch the queue so the next track starts instantly)",
    request: { query: z.object({ ids: z.string().regex(/^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,19}$/) }) },
    schema: z.object({ streams: z.array(StreamItem), missing: z.array(z.string()) }),
  }),
  async (c) => {
    const allow = env()
      .STREAM_ALLOWED_USER_IDS?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (allow?.length && !allow.includes(c.get("userId")))
      throw new HttpError(403, "Playback is not enabled for this account", "Forbidden");
    const r = await getStreams(c.req.valid("query").ids.split(","));
    // Private: the browser may reuse it for an hour; CDNs must not store it.
    c.header("cache-control", "private, max-age=3600");
    return c.json(r, 200);
  },
);
