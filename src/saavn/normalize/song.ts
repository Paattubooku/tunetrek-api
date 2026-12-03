import type { TSong } from "../../schemas/index.js";
import { artistsFrom, bool, decode, https, image, num } from "./common.js";

type Raw = Record<string, any>;

/**
 * Explicit field picking: encrypted_media_url, media_preview_url, vlink, rights and every
 * *_media_* field are never copied (PRD §3, §8.2).
 */
export function normalizeSong(r: Raw): TSong {
  const info: Raw = r.more_info ?? {};
  const album = info.album_id ? { id: String(info.album_id), name: decode(info.album) } : null;
  const playCount = num(r.play_count);
  return {
    id: String(r.id),
    type: "song",
    title: decode(r.title),
    subtitle: decode(r.subtitle),
    album,
    artists: artistsFrom(info),
    language: String(r.language ?? ""),
    year: num(r.year),
    ...(info.release_date ? { releaseDate: String(info.release_date) } : {}),
    durationSec: num(info.duration),
    explicit: bool(r.explicit_content),
    ...(playCount !== null ? { playCount } : {}),
    ...(info.label ? { label: decode(info.label) } : {}),
    image: image(r.image),
    permaUrl: https(String(r.perma_url ?? "")),
  };
}
