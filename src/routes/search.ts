import { OpenAPIHono, z } from "@hono/zod-openapi";
import { Album, Artist, Card, Page, Playlist, Song } from "../schemas/index.js";
import { search, searchAlbums, searchArtists, searchPlaylists, searchSongs } from "../services/catalog.js";
import { type AppEnv, GeoQuery, geoFor, jsonRoute, PageQuery, send } from "./util.js";

export const searchRoutes = new OpenAPIHono<AppEnv>();
const Q = z.string().min(1).max(100).openapi({ example: "anirudh" });
const pageQuery = z.object({ q: Q, ...PageQuery, lang: GeoQuery.lang, filterLang: z.enum(["true", "false"]).default("false") });

searchRoutes.openapi(
  jsonRoute({
    method: "get",
    path: "/v1/search",
    tags: ["Search"],
    summary: "Grouped search (top, songs, albums, artists, playlists)",
    request: { query: z.object({ q: Q }) },
    schema: z.object({ top: z.array(Card), songs: z.array(Card), albums: z.array(Card), artists: z.array(Card), playlists: z.array(Card) }),
  }),
  async (c) => send(c, await search(c.req.valid("query").q), 10 * 60),
);

const kinds = [
  ["songs", Song, searchSongs],
  ["albums", Album, searchAlbums],
  ["artists", Artist, searchArtists],
  ["playlists", Playlist, searchPlaylists],
] as const;

for (const [name, schema, fn] of kinds) {
  searchRoutes.openapi(
    jsonRoute({
      method: "get",
      path: `/v1/search/${name}`,
      tags: ["Search"],
      summary: `Paginated ${name} search`,
      request: { query: pageQuery },
      schema: z.object({ items: z.array(schema as z.ZodType), ...Page.shape }),
    }),
    async (c) => {
      const v = c.req.valid("query");
      const langs = v.filterLang === "true" ? geoFor(c, v).langs : undefined;
      return send(
        c,
        (await (fn as (q: string, p: number, l: number, g?: string[]) => ReturnType<typeof searchSongs>)(
          v.q,
          v.page,
          v.limit,
          langs,
        )) as never,
        10 * 60,
      );
    },
  );
}
