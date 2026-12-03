import { OpenAPIHono, z } from "@hono/zod-openapi";
import { waitUntil } from "@vercel/functions";
import { Album, Artist, Card, Page, Playlist, Section, Song } from "../schemas/index.js";
import {
  getAlbum,
  getArtist,
  getArtistAlbums,
  getArtistSongs,
  getPlaylist,
  getSongs,
  getSuggestions,
  resolve,
} from "../services/catalog.js";
import { HttpError } from "../services/errors.js";
import { albumRelated, playlistRelated, songRelated } from "../services/related.js";
import { getStreams } from "../services/stream.js";
import { type AppEnv, GeoQuery, geoFor, IdSchema, jsonRoute, PageQuery, send } from "./util.js";

export const catalogRoutes = new OpenAPIHono<AppEnv>();
const sort = z.enum(["popularity", "latest", "alphabetical"]).default("popularity");
const idParam = z.object({ id: IdSchema });

/** Warm the "related" rows while the client renders the detail page (its next request). */
const prefetch = (p: () => Promise<unknown>) => {
  try {
    waitUntil(
      p().then(
        () => undefined,
        () => undefined,
      ),
    );
  } catch {
    /* outside a request context (tests): skip */
  }
};

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/songs/{id}",
    tags: ["Songs"],
    summary: "Song metadata (comma list up to 20). Metadata only, never media URLs",
    request: { params: idParam, query: z.object({ related: z.enum(["true", "false"]).default("false") }) },
    schema: z.object({ songs: z.array(Song), related: z.array(Section).optional() }),
  }),
  async (c) => {
    const ids = c.req.valid("param").id.split(",").filter(Boolean);
    if (ids.length > 20) throw new HttpError(400, "At most 20 ids", "Bad Request");
    const wantRelated = c.req.valid("query").related === "true";
    if (ids.length === 1 && !wantRelated) prefetch(() => songRelated(ids[0] as string));
    const [songs, sugg] = await Promise.all([getSongs(ids), wantRelated ? getSuggestions(ids[0] as string, 20) : Promise.resolve(null)]);
    const related = sugg?.value.length ? [{ key: "reco", title: "You Might Like", position: 1, items: sugg.value }] : undefined;
    return send(c, { ...songs, value: { songs: songs.value, ...(related ? { related } : {}) } }, 6 * 3600);
  },
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/songs/{id}/suggestions",
    tags: ["Songs"],
    summary: "Songs like this one",
    request: { params: idParam, query: z.object({ limit: PageQuery.limit.default(20) }) },
    schema: z.array(Song),
  }),
  async (c) => send(c, await getSuggestions(c.req.valid("param").id, c.req.valid("query").limit), 3600),
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/albums/{id}",
    tags: ["Albums"],
    summary: "Album with songs (id or perma token)",
    request: { params: idParam },
    schema: Album,
  }),
  async (c) => {
    const id = c.req.valid("param").id;
    const r = await getAlbum(id);
    prefetch(() => albumRelated(id));
    return send(c, r, 6 * 3600);
  },
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/playlists/{id}",
    tags: ["Playlists"],
    summary: "Playlist with paged songs (id or perma token)",
    request: { params: idParam, query: z.object(PageQuery) },
    schema: z.object({ playlist: Playlist, ...Page.shape }),
  }),
  async (c) => {
    const { page, limit } = c.req.valid("query");
    const id = c.req.valid("param").id;
    const r = await getPlaylist(id, page, limit);
    const listId = r.value.items[0]?.id;
    if (page === 1 && listId) prefetch(() => playlistRelated(id, geoFor(c, {}).langs[0] ?? "hindi", listId));
    const { items, ...rest } = r.value;
    return send(c, { ...r, value: { playlist: items[0] as z.infer<typeof Playlist>, ...rest } }, 3600);
  },
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/artists/{id}",
    tags: ["Artists"],
    summary: "Artist page: top songs, albums, similar",
    request: { params: idParam },
    schema: Artist,
  }),
  async (c) => send(c, await getArtist(c.req.valid("param").id), 6 * 3600),
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/artists/{id}/songs",
    tags: ["Artists"],
    summary: "Artist songs, paged",
    request: { params: idParam, query: z.object({ page: PageQuery.page, sort }) },
    schema: z.object({ items: z.array(Song), page: z.number(), hasMore: z.boolean() }),
  }),
  async (c) => send(c, await getArtistSongs(c.req.valid("param").id, c.req.valid("query").page, c.req.valid("query").sort), 6 * 3600),
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/artists/{id}/albums",
    tags: ["Artists"],
    summary: "Artist albums, paged",
    request: { params: idParam, query: z.object({ page: PageQuery.page, sort }) },
    schema: z.object({ items: z.array(Album), page: z.number(), hasMore: z.boolean() }),
  }),
  async (c) => send(c, await getArtistAlbums(c.req.valid("param").id, c.req.valid("query").page, c.req.valid("query").sort), 6 * 3600),
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/resolve",
    tags: ["Resolve"],
    summary: "Turn a JioSaavn perma token into a typed item",
    request: {
      query: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), type: z.enum(["song", "album", "playlist", "artist"]) }),
    },
    schema: Card,
  }),
  async (c) => send(c, await resolve(c.req.valid("query").token, c.req.valid("query").type), 6 * 3600),
);

// ---- related ("more like this") rows: one call, resolved in parallel server-side ----
const Related = z.object({ sections: z.array(Section) });

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/albums/{id}/related",
    tags: ["Albums"],
    summary: "Rows for an album page: you might like, trending, same year, artists",
    request: { params: idParam },
    schema: Related,
  }),
  async (c) => {
    const r = await albumRelated(c.req.valid("param").id);
    return send(c, { ...r, value: { sections: r.value } }, 6 * 3600);
  },
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/playlists/{id}/related",
    tags: ["Playlists"],
    summary: "Rows for a playlist page: related and trending playlists",
    request: { params: idParam, query: z.object({ lang: GeoQuery.lang }) },
    schema: Related,
  }),
  async (c) => {
    const q = c.req.valid("query");
    const { langs } = geoFor(c, q);
    const r = await playlistRelated(c.req.valid("param").id, langs[0] ?? "hindi");
    // Trending depends on language: CDN-cache only when the language is in the URL.
    return send(c, { ...r, value: { sections: r.value } }, 6 * 3600, !!q.lang);
  },
);

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/songs/{id}/related",
    tags: ["Songs"],
    summary: "Rows for a song: you might like, same artists, trending, artists",
    request: { params: idParam },
    schema: Related,
  }),
  async (c) => {
    const r = await songRelated(c.req.valid("param").id);
    return send(c, { ...r, value: { sections: r.value } }, 6 * 3600);
  },
);

// ---- playback: stream URLs (owner decision, docs/decisions/0006-playback.md) ----
const StreamUrls = z.object({ "96": z.string().optional(), "160": z.string().optional(), "320": z.string().optional() });
const StreamItem = z.object({ id: z.string(), urls: StreamUrls, durationSec: z.number().nullable() });

catalogRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/stream",
    tags: ["Songs"],
    summary: "Stream URLs for up to 20 songs (batch the queue so the next track starts instantly)",
    request: { query: z.object({ ids: z.string().regex(/^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,19}$/) }) },
    schema: z.object({ streams: z.array(StreamItem), missing: z.array(z.string()) }),
  }),
  async (c) => {
    const r = await getStreams(c.req.valid("query").ids.split(","));
    // Stream URLs are stable: let the CDN share them for an hour (only when every id resolved).
    c.header(
      "cache-control",
      r.missing.length ? "public, max-age=60" : "public, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400",
    );
    return c.json(r, 200);
  },
);
