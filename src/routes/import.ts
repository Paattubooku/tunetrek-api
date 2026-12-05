import { createHash, randomBytes } from "node:crypto";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { best, cleanTitle, type ForeignSong, parseLines, query } from "../import/match.js";
import type { TSong } from "../schemas/index.js";
import { searchSongs } from "../services/catalog.js";
import { dbError, HttpError } from "../services/errors.js";
import { requireUser, type UserVars } from "../user/auth.js";
import { stripMedia, userClient } from "../user/supabase.js";
import { type AppEnv, jsonRoute } from "./util.js";

// Library import from Apple Music (docs/decisions/0008-apple-music-import.md).
// 1. The signed-in app creates an import code (stored hashed).
// 2. An iPhone Shortcut reads the Music library and POSTs each list with that code.
// 3. The signed-in app calls /step repeatedly; each call matches a few songs and saves them.

type UEnv = { Variables: AppEnv["Variables"] & UserVars };
export const importRoutes = new OpenAPIHono<UEnv>();
export const publicImportRoutes = new OpenAPIHono<AppEnv>();

const MAX_SONGS = 10_000;
/** Songs matched per /step call: two rounds of searches, well inside a function's time limit. */
const STEP = 12;
const CONCURRENCY = 6;
const MAX_UNMATCHED = 2000;
export const LIBRARY_PLAYLIST = "Apple Music library";

const hash = (code: string) => createHash("sha256").update(code.trim()).digest("hex");
const Kind = z.enum(["library", "favourites", "playlist"]);
const Ok = z.object({ ok: z.literal(true) });

// ---------- public: upload from the Shortcut ----------
publicImportRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/import/apple-music",
    tags: ["Import"],
    summary: "Upload one Apple Music list (library, favourites or a playlist) with an import code",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              code: z.string().trim().min(20).max(64),
              kind: Kind,
              name: z.string().trim().max(100).optional(),
              songs: z.string().max(3_000_000).describe('One song per line: "title ||| artist ||| album ||| duration"'),
            }),
          },
        },
        required: true,
      },
    },
    schema: z.object({ jobId: z.string(), songs: z.number(), name: z.string() }),
  }),
  async (c) => {
    const b = c.req.valid("json");
    const songs = parseLines(b.songs, MAX_SONGS);
    if (!songs.length) throw new HttpError(400, "No songs found in the upload", "Bad Request");
    const name = (
      b.name || (b.kind === "library" ? LIBRARY_PLAYLIST : b.kind === "favourites" ? "Favourite Songs" : "Apple Music playlist")
    ).slice(0, 100);
    const sb = await userClient();
    const { data, error } = await sb.rpc("import_upload", { p_code_hash: hash(b.code), p_kind: b.kind, p_name: name, p_songs: songs });
    if (error?.code === "28000")
      throw new HttpError(401, "Import code not recognised. Make a new one in TuneTrek → Settings.", "Unauthorized");
    if (error) throw dbError(error, "import");
    c.header("cache-control", "no-store");
    return c.json({ jobId: String(data), songs: songs.length, name }, 200);
  },
);

// ---------- signed in ----------
importRoutes.use("/v1/me/*", requireUser);

importRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/import-code",
    tags: ["Import"],
    summary: "Whether I have an import code, and when it was last used",
    schema: z.object({ exists: z.boolean(), createdAt: z.string().nullable(), lastUsedAt: z.string().nullable() }),
  }),
  async (c) => {
    const { data, error } = await c.get("sb").from("import_codes").select("created_at,last_used_at").maybeSingle();
    if (error) throw dbError(error, "import code");
    return c.json(
      { exists: !!data, createdAt: (data?.created_at as string) ?? null, lastUsedAt: (data?.last_used_at as string) ?? null },
      200,
    );
  },
);

importRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/import-code",
    tags: ["Import"],
    summary: "Make a new import code (replaces the old one). Shown once",
    schema: z.object({ code: z.string() }),
  }),
  async (c) => {
    const code = randomBytes(18).toString("base64url");
    const { error } = await c
      .get("sb")
      .from("import_codes")
      .upsert(
        { user_id: c.get("userId"), code_hash: hash(code), created_at: new Date().toISOString(), last_used_at: null },
        { onConflict: "user_id" },
      );
    if (error) throw dbError(error, "import code");
    return c.json({ code }, 200);
  },
);

importRoutes.openapi(
  jsonRoute({ method: "delete", path: "/v1/me/import-code", tags: ["Import"], summary: "Turn off my import code", schema: Ok }),
  async (c) => {
    const { error } = await c.get("sb").from("import_codes").delete().eq("user_id", c.get("userId"));
    if (error) throw dbError(error, "import code");
    return c.json({ ok: true as const }, 200);
  },
);

const JobSummary = z.object({
  id: z.string(),
  kind: Kind,
  name: z.string(),
  total: z.number(),
  done: z.number(),
  matched: z.number(),
  unmatched: z.number(),
  status: z.enum(["pending", "running", "done"]),
  createdAt: z.string(),
});
type Row = {
  id: string;
  kind: z.infer<typeof Kind>;
  name: string;
  total: number;
  progress: number;
  matched: number;
  unmatched: unknown[];
  status: "pending" | "running" | "done";
  created_at: string;
};
const summary = (r: Row): z.infer<typeof JobSummary> => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  total: r.total,
  done: r.progress,
  matched: r.matched,
  unmatched: Array.isArray(r.unmatched) ? r.unmatched.length : 0,
  status: r.status,
  createdAt: r.created_at,
});
const SUMMARY_COLS = "id,kind,name,total,progress,matched,unmatched,status,created_at";

importRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/imports",
    tags: ["Import"],
    summary: "My imports, newest first",
    schema: z.object({ items: z.array(JobSummary) }),
  }),
  async (c) => {
    const { data, error } = await c.get("sb").from("import_jobs").select(SUMMARY_COLS).order("created_at", { ascending: false }).limit(50);
    if (error) throw dbError(error, "imports");
    return c.json({ items: (data as Row[]).map(summary) }, 200);
  },
);

const jid = z.object({ id: z.string().uuid() });
importRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/imports/{id}/unmatched",
    tags: ["Import"],
    summary: "Songs from one import that had no match",
    request: { params: jid },
    schema: z.object({ items: z.array(z.object({ title: z.string(), artist: z.string() })) }),
  }),
  async (c) => {
    const { data, error } = await c.get("sb").from("import_jobs").select("unmatched").eq("id", c.req.valid("param").id).maybeSingle();
    if (error) throw dbError(error, "import");
    if (!data) throw new HttpError(404, "Import not found", "Not Found");
    return c.json({ items: (data.unmatched as { title: string; artist: string }[]) ?? [] }, 200);
  },
);

importRoutes.openapi(
  jsonRoute({
    method: "delete",
    path: "/v1/me/imports/{id}",
    tags: ["Import"],
    summary: "Remove an import",
    request: { params: jid },
    schema: Ok,
  }),
  async (c) => {
    const { error } = await c.get("sb").from("import_jobs").delete().eq("id", c.req.valid("param").id);
    if (error) throw dbError(error, "import");
    return c.json({ ok: true as const }, 200);
  },
);

/** Run `fn` over `xs`, at most `n` at a time, keeping order. */
async function mapLimit<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (i < xs.length) {
        const at = i++;
        out[at] = await fn(xs[at] as T);
      }
    }),
  );
  return out;
}

const candidates = (songs: TSong[]) =>
  songs.map((s) => ({ title: s.title, artists: s.artists.map((a) => a.name), album: s.album?.name ?? null, durationSec: s.durationSec }));

/** The TuneTrek song for a foreign one: search title + artist, then title + album. null = no match. */
export async function findSong(s: ForeignSong): Promise<TSong | null> {
  const tries = [query(s), s.album ? `${cleanTitle(s.title)} ${cleanTitle(s.album)}`.slice(0, 100) : null].filter((q): q is string => !!q);
  for (const q of tries) {
    const items = (await searchSongs(q, 1, 10)).value.items as TSong[];
    const at = best(s, candidates(items));
    if (at >= 0) return items[at] as TSong;
  }
  return null;
}

importRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/imports/step",
    tags: ["Import"],
    summary: "Match and save the next few songs of my oldest unfinished import. Call until `job` is null",
    schema: z.object({ job: JobSummary.nullable(), pending: z.number() }),
  }),
  async (c) => {
    const sb = c.get("sb");
    const userId = c.get("userId");
    const { data: open, error } = await sb
      .from("import_jobs")
      .select(`${SUMMARY_COLS},songs,playlist_id`)
      .neq("status", "done")
      .order("created_at", { ascending: true })
      .limit(20);
    if (error) throw dbError(error, "import");
    const job = (open as (Row & { songs: ForeignSong[]; playlist_id: string | null })[])[0];
    if (!job) return c.json({ job: null, pending: 0 }, 200);

    // Where matched songs go: Liked songs, or a playlist made (or reused) by name.
    let playlistId = job.playlist_id;
    if (job.kind !== "favourites" && !playlistId) {
      const { data: same } = await sb.from("user_playlists").select("id").eq("name", job.name).limit(1);
      playlistId = (same?.[0]?.id as string | undefined) ?? null;
      if (!playlistId) {
        const made = await sb.from("user_playlists").insert({ user_id: userId, name: job.name }).select("id").single();
        if (made.error) throw dbError(made.error, "playlist");
        playlistId = made.data.id as string;
      }
    }

    // Rows can also arrive through the database function directly, so coerce each entry.
    const slice: ForeignSong[] = job.songs.slice(job.progress, job.progress + STEP).map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");
      return {
        title: str(o.title),
        artist: str(o.artist),
        album: str(o.album),
        durationSec: typeof o.durationSec === "number" ? o.durationSec : null,
      };
    });
    const found = await mapLimit(slice, CONCURRENCY, async (s) => {
      if (!s.title) return null;
      try {
        return await findSong(s);
      } catch {
        return "error" as const;
      }
    });
    // Stop before the first song whose search failed, so it is retried on the next call.
    const firstError = found.indexOf("error");
    const handled = firstError === -1 ? found.length : firstError;
    const hits = found.slice(0, handled).filter((x): x is TSong => !!x && x !== "error");
    const misses = slice
      .slice(0, handled)
      .filter((_, i) => !found[i])
      .map((s) => ({ title: s.title, artist: s.artist }));

    if (hits.length && job.kind === "favourites") {
      const rows = hits.map((s) => ({ user_id: userId, item_id: s.id, item_type: "song", item: stripMedia(s) }));
      const { error: e } = await sb.from("favorites").upsert(rows, { onConflict: "user_id,item_type,item_id", ignoreDuplicates: true });
      if (e) throw dbError(e, "favorites");
    } else if (hits.length && playlistId) {
      const { data: last } = await sb
        .from("user_playlist_items")
        .select("position")
        .eq("playlist_id", playlistId)
        .order("position", { ascending: false })
        .limit(1);
      const base = ((last?.[0]?.position as number | undefined) ?? -1) + 1;
      const unique = [...new Map(hits.map((s) => [s.id, s])).values()];
      const rows = unique.map((s, i) => ({ playlist_id: playlistId, song_id: s.id, item: stripMedia(s), position: base + i }));
      const { error: e } = await sb.from("user_playlist_items").upsert(rows, { onConflict: "playlist_id,song_id", ignoreDuplicates: true });
      if (e) throw dbError(e, "playlist");
    }

    const progress = job.progress + handled;
    const unmatched = [...(job.unmatched as unknown[]), ...misses].slice(0, MAX_UNMATCHED);
    const next = {
      progress,
      matched: job.matched + hits.length,
      unmatched,
      playlist_id: playlistId,
      status: progress >= job.total ? "done" : "running",
      updated_at: new Date().toISOString(),
    };
    const { error: ue } = await sb.from("import_jobs").update(next).eq("id", job.id);
    if (ue) throw dbError(ue, "import");
    if (handled === 0) throw new HttpError(502, "The music catalogue didn't answer. Try again in a moment.", "Bad Gateway");
    const pending = (open as Row[]).length - (next.status === "done" ? 1 : 0);
    return c.json({ job: summary({ ...job, ...next, status: next.status as Row["status"] }), pending }, 200);
  },
);
