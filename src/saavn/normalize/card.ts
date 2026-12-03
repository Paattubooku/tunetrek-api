import type { TCard } from "../../schemas/index.js";
import { normalizeAlbum, normalizeArtist, normalizePlaylist } from "./album.js";
import { decode, https, image } from "./common.js";
import { normalizeSong } from "./song.js";

type Raw = Record<string, any>;

/** Any JioSaavn item → Card. Unknown types become GenericCard; never throws on a new type. */
export function normalizeCard(r: Raw): TCard {
  switch (r.type) {
    case "song":
      return normalizeSong(r);
    case "album":
      return normalizeAlbum(r);
    case "playlist":
      return normalizePlaylist(r);
    case "artist":
      return normalizeArtist({ ...r, name: r.name ?? r.title });
    default:
      return {
        type: String(r.type ?? "unknown"),
        id: String(r.id ?? ""),
        title: decode(r.title ?? r.name),
        ...(r.subtitle ? { subtitle: decode(r.subtitle) } : {}),
        image: image(r.image),
        permaUrl: https(String(r.perma_url ?? "")),
      };
  }
}
