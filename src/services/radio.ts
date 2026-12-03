import type { Cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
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

export async function createStation(req: StationRequest): Promise<string> {
  const run = async (call: string, params: Record<string, string | number | undefined>) => {
    const r = await saavnFetch<Raw>(call, params, { ctx: RADIO_CTX });
    const id = r.data?.stationid;
    if (!id) throw new HttpError(502, "Could not create station", "Bad Gateway");
    return String(id);
  };
  switch (req.type) {
    case "song":
      return run(CALLS.radioCreateEntity, { entity_id: JSON.stringify([req.songId]), entity_type: "queue" });
    case "pid":
      return run(CALLS.radioCreate, { pid: req.pid, language: "hindi" });
    case "artist":
      return run(CALLS.radioCreateArtist, { name: req.name, query: req.name, language: req.lang ?? "hindi" });
    case "featured":
      return run(CALLS.radioCreateFeatured, { name: req.name, language: req.lang ?? "hindi" });
  }
}

export async function stationSongs(stationId: string, limit: number, next: 0 | 1 = 0): Promise<TSong[]> {
  const r = await saavnFetch<Raw>(CALLS.radioSongs, { stationid: stationId, k: limit, next }, { ctx: RADIO_CTX });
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
