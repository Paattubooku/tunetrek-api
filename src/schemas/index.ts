import { z } from "@hono/zod-openapi";

export const Image = z.object({ small: z.string(), medium: z.string(), large: z.string() }).openapi("Image");
export const ArtistRef = z
  .object({
    id: z.string(),
    name: z.string(),
    role: z.string().optional(),
    image: Image.optional(),
    permaUrl: z.string(),
  })
  .openapi("ArtistRef");

export const Song = z
  .object({
    id: z.string(),
    type: z.literal("song"),
    title: z.string(),
    subtitle: z.string(),
    album: z.object({ id: z.string(), name: z.string() }).nullable(),
    artists: z.array(ArtistRef),
    language: z.string(),
    year: z.number().nullable(),
    releaseDate: z.string().optional(),
    durationSec: z.number().nullable(),
    explicit: z.boolean(),
    playCount: z.number().optional(),
    label: z.string().optional(),
    image: Image,
    permaUrl: z.string(),
  })
  .openapi("Song");

export const Album = z
  .object({
    id: z.string(),
    type: z.literal("album"),
    title: z.string(),
    artists: z.array(ArtistRef),
    year: z.number().nullable(),
    language: z.string(),
    songCount: z.number().nullable(),
    image: Image,
    permaUrl: z.string(),
    songs: z.array(Song).optional(),
  })
  .openapi("Album");

export const Playlist = z
  .object({
    id: z.string(),
    type: z.literal("playlist"),
    title: z.string(),
    subtitle: z.string(),
    songCount: z.number().nullable(),
    followers: z.number().optional(),
    image: Image,
    permaUrl: z.string(),
    songs: z.array(Song).optional(),
  })
  .openapi("Playlist");

const ArtistBase = z.object({
  id: z.string(),
  type: z.literal("artist"),
  name: z.string(),
  image: Image,
  followers: z.number().optional(),
  isVerified: z.boolean().optional(),
  permaUrl: z.string(),
});
export const Artist = ArtistBase.extend({
  bio: z.string().optional(),
  topSongs: z.array(Song).optional(),
  topAlbums: z.array(Album).optional(),
  similar: z.array(ArtistBase).optional(),
}).openapi("Artist");

export const GenericCard = z
  .object({ type: z.string(), id: z.string(), title: z.string(), subtitle: z.string().optional(), image: Image, permaUrl: z.string() })
  .openapi("GenericCard");

export const Card = z.union([Song, Album, Playlist, Artist, GenericCard]).openapi("Card");

export const Section = z
  .object({ key: z.string(), title: z.string(), subtitle: z.string().optional(), position: z.number(), items: z.array(Card) })
  .openapi("Section");

export const Location = z
  .object({ city: z.string(), state: z.string(), matched: z.boolean().nullable(), source: z.enum(["query", "headers", "default"]) })
  .openapi("Location");

export const Home = z
  .object({
    location: Location,
    city: Section.nullable(),
    sections: z.array(Section),
    updatedAt: z.string(),
    warning: z.string().optional(),
  })
  .openapi("Home");

export const Page = z.object({ page: z.number(), limit: z.number(), total: z.number().optional(), hasMore: z.boolean() });

export const Problem = z
  .object({ type: z.string(), title: z.string(), status: z.number(), detail: z.string().optional(), requestId: z.string().optional() })
  .openapi("Problem");

export type TImage = z.infer<typeof Image>;
export type TArtistRef = z.infer<typeof ArtistRef>;
export type TSong = z.infer<typeof Song>;
export type TAlbum = z.infer<typeof Album>;
export type TPlaylist = z.infer<typeof Playlist>;
export type TArtist = z.infer<typeof Artist>;
export type TCard = z.infer<typeof Card>;
export type TSection = z.infer<typeof Section>;
export type THome = z.infer<typeof Home>;
