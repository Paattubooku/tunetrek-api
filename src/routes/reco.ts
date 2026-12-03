import { OpenAPIHono, z } from "@hono/zod-openapi";
import { continueFrom, forYou, loadTaste, summary } from "../reco/engine.js";
import { myRadio, nextSongs, startPersonal } from "../reco/radio.js";
import { Image, Section, Song } from "../schemas/index.js";
import { HttpError } from "../services/errors.js";
import { requireUser, type UserVars } from "../user/auth.js";
import { stripMedia } from "../user/supabase.js";
import { type AppEnv, jsonRoute } from "./util.js";

type UEnv = { Variables: AppEnv["Variables"] & UserVars };
export const recoRoutes = new OpenAPIHono<UEnv>();
recoRoutes.use("/v1/me/*", requireUser);

const SongId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Ok = z.object({ ok: z.literal(true) });
const MixBase = z.object({
  id: z.string(),
  kind: z.enum(["daily", "discover", "repeat"]),
  title: z.string(),
  subtitle: z.string(),
  description: z.string(),
  image: Image,
  covers: z.array(Image),
  updatedAt: z.string(),
});
const MixSummary = MixBase.extend({ songCount: z.number() }).openapi("MixSummary");
const Mix = MixBase.extend({ songs: z.array(Song) }).openapi("Mix");
const ForYou = z
  .object({ coldStart: z.boolean(), mixes: z.array(MixSummary), sections: z.array(Section), updatedAt: z.string() })
  .openapi("ForYou");

const fail = (error: { message: string } | null, what: string) => {
  if (error) throw new HttpError(502, `${what}: ${error.message}`, "Bad Gateway");
};

recoRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/listen",
    tags: ["For you"],
    summary: "Record how a song was listened to (complete, play of 30 s+, or early skip)",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              songId: SongId,
              item: z.record(z.string(), z.unknown()),
              event: z.enum(["complete", "play", "skip"]),
              ms: z.number().int().min(0).max(3_600_000).default(0),
            }),
          },
        },
        required: true,
      },
    },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const { error } = await c
      .get("sb")
      .rpc("record_listen", { p_song_id: b.songId, p_item: stripMedia(b.item), p_event: b.event, p_ms: b.ms });
    fail(error, "listen");
    return c.json({ ok: true as const }, 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/for-you",
    tags: ["For you"],
    summary: "Daily Mixes, Discover Weekly, On Repeat and 'Because you listened to' rows",
    schema: ForYou,
  }),
  async (c) => {
    const r = await forYou(c.get("sb"), c.get("userId"));
    return c.json({ ...r, mixes: r.mixes.map(summary) }, 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/mixes/{id}",
    tags: ["For you"],
    summary: "One mix with its songs",
    request: { params: z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/) }) },
    schema: Mix,
  }),
  async (c) => {
    const { id } = c.req.valid("param");
    const m = (await forYou(c.get("sb"), c.get("userId"))).mixes.find((x) => x.id === id);
    if (!m) throw new HttpError(404, "Mix not found", "Not Found");
    return c.json(m, 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/continue",
    tags: ["For you"],
    summary: "Autoplay: songs to keep going after the queue ends",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({ seedIds: z.array(SongId).max(20).default([]), exclude: z.array(SongId).max(500).default([]) }),
          },
        },
        required: true,
      },
    },
    schema: z.object({ songs: z.array(Song) }),
  }),
  async (c) => {
    const b = c.req.valid("json");
    return c.json({ songs: await continueFrom(c.get("sb"), b.seedIds, b.exclude) }, 200);
  },
);

const NiType = z.enum(["song", "artist"]);
recoRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/not-interested",
    tags: ["For you"],
    summary: "Songs and artists hidden from recommendations",
    schema: z.array(z.object({ type: NiType, id: z.string(), name: z.string().nullable() })),
  }),
  async (c) => {
    const { data, error } = await c
      .get("sb")
      .from("not_interested")
      .select("item_type,item_id,name")
      .order("created_at", { ascending: false });
    fail(error, "not interested");
    return c.json(
      (data ?? []).map((r) => ({
        type: r.item_type as "song" | "artist",
        id: r.item_id as string,
        name: (r.name as string | null) ?? null,
      })),
      200,
    );
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/not-interested",
    tags: ["For you"],
    summary: "Never recommend this song or artist",
    request: {
      body: {
        content: { "application/json": { schema: z.object({ type: NiType, id: SongId, name: z.string().max(200).optional() }) } },
        required: true,
      },
    },
    schema: Ok,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const { error } = await c
      .get("sb")
      .from("not_interested")
      .upsert(
        { user_id: c.get("userId"), item_type: b.type, item_id: b.id, name: b.name ?? null },
        { onConflict: "user_id,item_type,item_id" },
      );
    fail(error, "not interested");
    return c.json({ ok: true as const }, 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "delete",
    path: "/v1/me/not-interested/{type}/{id}",
    tags: ["For you"],
    summary: "Allow a hidden song or artist again",
    request: { params: z.object({ type: NiType, id: SongId }) },
    schema: Ok,
  }),
  async (c) => {
    const p = c.req.valid("param");
    const { error } = await c.get("sb").from("not_interested").delete().eq("item_type", p.type).eq("item_id", p.id);
    fail(error, "not interested");
    return c.json({ ok: true as const }, 200);
  },
);

// ---------------- radio ----------------

const StationIdSchema = z.string().regex(/^[A-Za-z0-9_,~^.-]{1,240}$/);
const PersonalStation = z
  .object({ id: z.enum(["mine", "discovery"]), title: z.string(), subtitle: z.string(), covers: z.array(Image) })
  .openapi("PersonalStation");
const MyRadio = z
  .object({
    coldStart: z.boolean(),
    stations: z.array(PersonalStation),
    artists: z.array(z.object({ id: z.string(), name: z.string(), image: Image })),
    languages: z.array(z.string()),
  })
  .openapi("MyRadio");
const StationSongs = z.object({ stationId: z.string(), songs: z.array(Song) });

recoRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/me/radio",
    tags: ["Radio"],
    summary: "Personal stations: My Radio, Discovery Radio and the listener's top artists",
    schema: MyRadio,
  }),
  async (c) => {
    const taste = await loadTaste(c.get("sb"));
    c.header("cache-control", "private, no-store");
    return c.json(myRadio(taste), 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/radio/stations",
    tags: ["Radio"],
    summary: "Start My Radio or Discovery Radio",
    request: {
      body: { content: { "application/json": { schema: z.object({ mode: z.enum(["mine", "discovery"]) }) } }, required: true },
    },
    schema: StationSongs,
  }),
  async (c) => {
    const r = await startPersonal(c.get("sb"), c.req.valid("json").mode);
    if (!r?.songs.length) throw new HttpError(502, "Could not start this station", "Bad Gateway");
    c.header("cache-control", "no-store");
    return c.json(r, 200);
  },
);

recoRoutes.openapi(
  jsonRoute({
    method: "post",
    path: "/v1/me/radio/next",
    tags: ["Radio"],
    summary: "Next songs of any station, filtered by the listener's taste and this session's skips",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              stationId: StationIdSchema,
              mode: z.enum(["mine", "discovery", "station"]).default("station"),
              exclude: z.array(SongId).max(300).default([]),
              skipped: z.array(SongId).max(100).default([]),
              limit: z.number().int().min(1).max(30).default(15),
            }),
          },
        },
        required: true,
      },
    },
    schema: StationSongs,
  }),
  async (c) => {
    const b = c.req.valid("json");
    const songs = await nextSongs(c.get("sb"), b.stationId, { mode: b.mode, exclude: b.exclude, sessionSkips: b.skipped, limit: b.limit });
    c.header("cache-control", "no-store");
    return c.json({ stationId: b.stationId, songs }, 200);
  },
);
