import type { TSong } from "../../schemas/index.js";
import { normalizeSong } from "./song.js";

type Raw = Record<string, any>;

/**
 * webradio.getSong returns an object keyed "0".."n" (each `{ song }`) plus `stationid`;
 * with k=1 it is a single `{ song }`. An `error` key means no songs.
 */
export function normalizeRadioSongs(r: Raw): TSong[] {
  if (!r || typeof r !== "object") return [];
  const out: TSong[] = [];
  if (r.song?.id) out.push(normalizeSong(r.song));
  for (const k of Object.keys(r)) {
    if (!/^\d+$/.test(k)) continue;
    const s = r[k]?.song;
    if (s?.id) out.push(normalizeSong(s));
  }
  return out;
}
