import type { Cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
import { langCookie } from "../saavn/cookies.js";
import { CALLS } from "../saavn/endpoints.js";
import { normalizeRadioSongs } from "../saavn/normalize/radio.js";
import type { TSong } from "../schemas/index.js";
import { getSongs } from "./catalog.js";
import { HttpError } from "./errors.js";
import { rememberStreams } from "./stream.js";

type Raw = Record<string, any>;
export type StationRequest =
  | { type: "song"; songId: string }
  | { type: "pid"; pid: string }
  | { type: "artist"; name: string; artistId?: string | undefined; lang?: string | undefined }
  | { type: "featured"; name: string; lang?: string | undefined };

const RADIO_CTX = "android";

/**
 * JioSaavn picks a station's songs by the `L` (language) cookie sent with webradio.getSong; the
 * `language` param is ignored. So the languages travel inside the station id we hand out
 * (`<raw>~L~tamil.english`) and every later batch sends them again.
 */
const LANG_TAG = "~L~";
export function parseLangs(s: string | undefined): string[] {
  const all = (s ?? "")
    .toLowerCase()
    .split(/[,.]/)
    .map((x) => x.trim());
  return [...new Set(all.filter((x) => /^[a-z]{2,20}$/.test(x)))].slice(0, 5);
}
export const tagStation = (raw: string, langs: string[]): string => (langs.length ? `${raw}${LANG_TAG}${langs.join(".")}` : raw);
export function untagStation(id: string): { raw: string; langs: string[] } {
  const i = id.lastIndexOf(LANG_TAG);
  return i < 0 ? { raw: id, langs: [] } : { raw: id.slice(0, i), langs: parseLangs(id.slice(i + LANG_TAG.length)) };
}
const radioOpts = (langs: string[]) => ({ ctx: RADIO_CTX, ...(langs.length ? { cookie: langCookie(langs.join(",")) } : {}) });

/** Languages a station plays in: the listener's for artist stations, the station's own for featured ones. */
const stationLangs = (req: StationRequest): string[] => (req.type === "artist" || req.type === "featured" ? parseLangs(req.lang) : []);

export async function createStation(req: StationRequest): Promise<string> {
  const langs = stationLangs(req);
  const run = async (call: string, params: Record<string, string | number | undefined>) => {
    const r = await saavnFetch<Raw>(call, params, radioOpts(langs));
    const id = r.data?.stationid;
    if (!id) throw new HttpError(502, "Could not create station", "Bad Gateway");
    return tagStation(String(id), langs);
  };
  switch (req.type) {
    case "song":
      return run(CALLS.radioCreateEntity, { entity_id: JSON.stringify([req.songId]), entity_type: "queue" });
    case "pid":
      return run(CALLS.radioCreate, { pid: req.pid, language: "hindi" });
    case "artist":
      return run(CALLS.radioCreateArtist, { name: req.name, query: req.name, language: langs[0] ?? "hindi" });
    case "featured":
      return run(CALLS.radioCreateFeatured, { name: req.name, language: langs[0] ?? "hindi" });
  }
}

export async function stationSongs(stationId: string, limit: number, next: 0 | 1 = 0): Promise<TSong[]> {
  const { raw, langs } = untagStation(stationId);
  const r = await saavnFetch<Raw>(CALLS.radioSongs, { stationid: raw, k: limit, next }, radioOpts(langs));
  rememberStreams(r.data);
  return normalizeRadioSongs(r.data);
}

/** Create a station and return its first batch in one call; seed song first for song stations. */
export async function startStation(req: StationRequest, limit = 20): Promise<{ stationId: string; songs: TSong[] }> {
  const stationId = await createStation(req);
  const [songs, seed] = await Promise.all([
    stationSongs(stationId, limit),
    req.type === "song"
      ? getSongs([req.songId])
          .then((s) => s.value[0])
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  const merged = seed ? [seed, ...songs.filter((s) => s.id !== seed.id)] : songs;
  return { stationId, songs: merged };
}

export const getStationSongs = (stationId: string, limit: number, next: 0 | 1): Promise<TSong[]> => stationSongs(stationId, limit, next);

export type { Cached };

/**
 * JioSaavn's own "queue" radio seeded with several songs at once: its crowd-based
 * "people who play these also play" engine. The best candidate source for recommendations.
 */
export async function queueRadio(songIds: string[], langs: string[], limit = 40): Promise<TSong[]> {
  const ids = [...new Set(songIds)].slice(0, 15);
  if (!ids.length) return [];
  const opts = radioOpts(parseLangs(langs.join(",")));
  const r = await saavnFetch<Raw>(CALLS.radioCreateEntity, { entity_id: JSON.stringify(ids), entity_type: "queue" }, opts);
  const id = r.data?.stationid;
  if (!id) return [];
  const s = await saavnFetch<Raw>(CALLS.radioSongs, { stationid: String(id), k: limit, next: 1 }, opts);
  rememberStreams(s.data);
  return normalizeRadioSongs(s.data);
}

/** A JioSaavn queue station seeded with several songs; returns a tagged station id for later batches. */
export async function createQueueStation(songIds: string[], langs: string[]): Promise<string | null> {
  const ids = [...new Set(songIds)].slice(0, 15);
  if (!ids.length) return null;
  const l = parseLangs(langs.join(","));
  const r = await saavnFetch<Raw>(CALLS.radioCreateEntity, { entity_id: JSON.stringify(ids), entity_type: "queue" }, radioOpts(l));
  const id = r.data?.stationid;
  return id ? tagStation(String(id), l) : null;
}
