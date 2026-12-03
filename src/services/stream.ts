import CryptoJS from "crypto-js";
import { LRUCache } from "lru-cache";
import { saavnFetch } from "../saavn/client.js";
import { CALLS } from "../saavn/endpoints.js";

/**
 * Personal-use playback (owner decision, docs/decisions/0006-playback.md): turns JioSaavn's
 * `encrypted_media_url` into CDN stream URLs. Only served on the signed-in `/v1/me/stream` route,
 * never in public catalog responses; the encrypted field itself never leaves the server.
 *
 * Speed: every catalog fetch that already has the raw song (song/album/playlist/radio/artist)
 * remembers its stream here, so pressing play is usually a pure memory hit; misses are batched
 * into one `song.getDetails` call for up to 20 ids.
 */
type Raw = Record<string, any>;
export const QUALITIES = ["96", "160", "320"] as const;
export type Quality = (typeof QUALITIES)[number];
export type Stream = { id: string; urls: Partial<Record<Quality, string>>; durationSec: number | null };

const KEY = CryptoJS.enc.Utf8.parse("38346591");
const QUALITY_RE = /_(12|48|96|160|320)(?=[._])/;
const store = new LRUCache<string, Stream>({ max: 20_000, ttl: 24 * 3600 * 1000 });

export function decryptMediaUrl(enc: string): string | null {
  try {
    const out = CryptoJS.DES.decrypt(CryptoJS.lib.CipherParams.create({ ciphertext: CryptoJS.enc.Base64.parse(enc) }), KEY, {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.Pkcs7,
    }).toString(CryptoJS.enc.Utf8);
    // Only ever hand out JioSaavn CDN URLs (and always over https).
    if (!/^https?:\/\/[a-z0-9.-]+\.saavncdn\.com\//i.test(out)) return null;
    return out.replace(/^http:/i, "https:");
  } catch {
    return null;
  }
}

function toStream(r: Raw): Stream | null {
  const id = r?.id;
  const enc: unknown = r?.encrypted_media_url ?? r?.more_info?.encrypted_media_url;
  if (typeof id !== "string" || typeof enc !== "string" || !enc) return null;
  const base = decryptMediaUrl(enc);
  if (!base) return null;
  const has320 = String(r["320kbps"] ?? r.more_info?.["320kbps"] ?? "") === "true";
  const urls: Stream["urls"] = {};
  if (QUALITY_RE.test(base)) {
    for (const q of QUALITIES) if (q !== "320" || has320) urls[q] = base.replace(QUALITY_RE, `_${q}`);
  } else {
    urls["160"] = base;
  }
  const d = Number(r.duration ?? r.more_info?.duration);
  return { id, urls, durationSec: Number.isFinite(d) && d > 0 ? d : null };
}

/** Walk a raw JioSaavn payload (bounded) and remember every song's stream. Never throws. */
export function rememberStreams(payload: unknown, depth = 0): void {
  if (depth > 4 || !payload || typeof payload !== "object") return;
  if (Array.isArray(payload)) {
    for (const x of payload.slice(0, 200)) rememberStreams(x, depth + 1);
    return;
  }
  const r = payload as Raw;
  if (r.type === "song" || r.encrypted_media_url || r.more_info?.encrypted_media_url) {
    const s = toStream(r);
    if (s) store.set(s.id, s);
  }
  for (const k of ["songs", "list", "topSongs", "results", "data"]) if (r[k]) rememberStreams(r[k], depth + 1);
  if (r.song && typeof r.song === "object") rememberStreams(r.song, depth + 1);
  // radio shape: { stationid, "0": { song }, "1": { song }, ... }
  for (const [k, v] of Object.entries(r)) if (/^\d+$/.test(k)) rememberStreams(v, depth + 1);
}

const inflight = new Map<string, Promise<void>>();

/** Streams for up to 20 ids: memory first, then ONE upstream call for the rest. */
export async function getStreams(ids: string[]): Promise<{ streams: Stream[]; missing: string[] }> {
  const want = [...new Set(ids)];
  const miss = want.filter((id) => !store.has(id));
  if (miss.length) {
    const key = miss.join(",");
    let p = inflight.get(key);
    if (!p) {
      p = saavnFetch<Raw>(CALLS.songDetails, { pids: key })
        .then((r) => rememberStreams(r.data))
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    await p;
  }
  const streams: Stream[] = [];
  const missing: string[] = [];
  for (const id of want) {
    const s = store.get(id);
    if (s) streams.push(s);
    else missing.push(id);
  }
  return { streams, missing };
}

export const _streamStoreForTests = store;
