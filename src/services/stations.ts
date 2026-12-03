import { cached } from "../cache/index.js";
import { saavnFetch } from "../saavn/client.js";
import { langCookie } from "../saavn/cookies.js";
import { CALLS } from "../saavn/endpoints.js";
import { decode, https } from "../saavn/normalize/common.js";
import type { TImage } from "../schemas/index.js";
import { parseLangs } from "./radio.js";

/**
 * JioSaavn's radio directory: about 28 hand-made stations per language (moods, decades,
 * devotional, kids, popular artists), each with its own colour and cover.
 */

export type StationCategory = "moods" | "decades" | "artists" | "devotional" | "kids";
export type Station = {
  id: string;
  kind: "featured" | "artist";
  name: string;
  lang: string;
  description: string;
  color: string;
  image: TImage;
  category: StationCategory;
};
export type StationShelf = { key: StationCategory; title: string; stations: Station[] };

const DECADES =
  /\d0s\b|retro|oldies|classics?\b|old is gold|golden|millennium|nostalgia|animutyalu|suvarna|june te sone|pattupetti|endendigu/i;
const KIDS = /nursery|rhymes?\b|kiddie|baal geet|kids|chella kannane/i;
const DEVOTIONAL =
  /\bsai(baba)?\b|ezhumalai|venkate|balaji|perumal|tirupati|govinda|ganesh|ganpati|hanuman|bajrang|yesu|yeshu|jesus|masih|allah|allavin|bhakti|bhajan|kirtan|murugan|amman|maakali|lakshmi|\bshiv|shankar|shambo|bhole|krishna|\brama?\b|narayan|deivam|devare|aalayam|\bmata\b|ambe|jinendra|ayyappa|stuti|shakti|\bguru|rabb|roohani|swami|vitthal|datta|devi|durge|raghavendra|namah|aradhana|guruvayoor|keshava|kutcheri|kacheri|sabha|vachana|balak nath|tatvika|sufiyana|qalaam|gurbani/i;

export function categorize(name: string, kind: Station["kind"]): StationCategory {
  if (kind === "artist") return "artists";
  if (KIDS.test(name)) return "kids";
  if (DEVOTIONAL.test(name)) return "devotional";
  if (DECADES.test(name)) return "decades";
  return "moods";
}

/** A stable, pleasant fallback colour when JioSaavn sends none. */
const PALETTE = ["#e33b81", "#17a2ea", "#7f9651", "#b91d28", "#8755d1", "#d18304", "#029196", "#cf47c4"];
export function fallbackColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length] as string;
}

type Raw = Record<string, any>;

/** Station covers come as name_150x150.jpg; artist photos sometimes have no size at all (name.jpg). */
export function stationImage(raw: unknown): TImage {
  const u = typeof raw === "string" ? https(raw) : "";
  if (!u) return { small: "", medium: "", large: "" };
  const sized = /\d{2,3}x\d{2,3}(?=\.\w+$)/;
  const at = (n: number) => (sized.test(u) ? u.replace(sized, `${n}x${n}`) : u.replace(/(\.\w+)$/, `_${n}x${n}$1`));
  return { small: at(150), medium: at(150), large: at(500) };
}

export function normalizeStations(raw: unknown, lang: string): Station[] {
  if (!Array.isArray(raw)) return [];
  const out: Station[] = [];
  for (const r of raw as Raw[]) {
    const info = (r?.more_info ?? {}) as Raw;
    const name = decode(r?.title ?? info.station_display_text ?? "").trim();
    const l = String(info.language ?? lang).toLowerCase();
    // Unsupported languages come back as Hindi stations; keep only the language asked for.
    if (!name || l !== lang || r?.type !== "radio_station") continue;
    const kind: Station["kind"] = info.featured_station_type === "artist" ? "artist" : "featured";
    const query = decode(info.query ?? "").trim();
    const color = /^#[0-9a-f]{6}$/i.test(String(info.color ?? "")) ? String(info.color).toLowerCase() : fallbackColor(name);
    out.push({
      id: `${kind}:${lang}:${kind === "artist" && query ? query : name}`,
      kind,
      name: kind === "artist" && query ? query : name,
      lang,
      description: decode(info.description ?? "").trim(),
      color,
      image: stationImage(r?.image),
      category: categorize(name, kind),
    });
  }
  return out;
}

const TITLES: Record<StationCategory, string> = {
  moods: "Moods & moments",
  decades: "Through the decades",
  artists: "Artist stations",
  devotional: "Devotional",
  kids: "For kids",
};
const ORDER: StationCategory[] = ["moods", "decades", "artists", "devotional", "kids"];

/** Round-robin across languages so every language shows up near the start of each shelf. */
export function shelves(byLang: Station[][]): StationShelf[] {
  const merged: Station[] = [];
  const seen = new Set<string>();
  const max = Math.max(0, ...byLang.map((l) => l.length));
  for (let i = 0; i < max; i++) {
    for (const list of byLang) {
      const s = list[i];
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        merged.push(s);
      }
    }
  }
  return ORDER.map((key) => ({ key, title: TITLES[key], stations: merged.filter((s) => s.category === key) })).filter(
    (s) => s.stations.length,
  );
}

const DIRECTORY_TTL = 6 * 3600;

async function directoryFor(lang: string): Promise<Station[]> {
  const r = await cached(`v2:radio-directory:${lang}`, DIRECTORY_TTL, async () => {
    const res = await saavnFetch<unknown>(CALLS.radioDirectory, { language: lang }, { cookie: langCookie(lang) });
    // The directory comes back in a random order each call; sort so a cached copy reads the same.
    return normalizeStations(res.data, lang).sort((a, b) => a.name.localeCompare(b.name));
  });
  return r.value;
}

export async function stationDirectory(langs: string[]): Promise<StationShelf[]> {
  const list = parseLangs(langs.join(",")).slice(0, 5);
  const use = list.length ? list : ["hindi"];
  // Categories are worked out on every read, so a cached directory never keeps an outdated one.
  const byLang = await Promise.all(
    use.map((l) =>
      directoryFor(l)
        .then((list) => list.map((st) => ({ ...st, category: categorize(st.name, st.kind) })))
        .catch(() => [] as Station[]),
    ),
  );
  return shelves(byLang);
}
