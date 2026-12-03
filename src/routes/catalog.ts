import { OpenAPIHono, z } from "@hono/zod-openapi";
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
import { type AppEnv, IdSchema, jsonRoute, PageQuery, send } from "./util.js";

export const catalogRoutes = new OpenAPIHono<AppEnv>();
const sort = z.enum(["popularity", "latest", "alphabetical"]).default("popularity");
const idParam = z.object({ id: IdSchema });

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
  async (c) => send(c, await getAlbum(c.req.valid("param").id), 6 * 3600),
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
    const r = await getPlaylist(c.req.valid("param").id, page, limit);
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
