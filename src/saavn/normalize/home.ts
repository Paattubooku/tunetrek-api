import type { TCard, TSection } from "../../schemas/index.js";
import { normalizeCard } from "./card.js";
import { decode } from "./common.js";

type Raw = Record<string, any>;

const DROP = (key: string) => key === "history" || key === "global_config" || key === "browse_discover" || key === "modules";

/**
 * Card types the app can open or play. Landing modules are kept as JioSaavn orders them (including the
 * editorial "promo:vx:*" rows such as Fresh Hits or Best Of 90s), but items of other types (podcast
 * shows, channels) are left out, and a module left empty by that is skipped.
 */
const PLAYABLE = new Set(["song", "album", "playlist", "artist", "radio_station"]);

const strip = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Case- and diacritics-insensitive: does the city section title name the requested city? */
export function cityMatches(title: string | null | undefined, city: string): boolean {
  if (!title) return false;
  return strip(title).includes(strip(city));
}

function toSection(key: string, mod: Raw | undefined, items: Raw[]): TSection {
  const cards: TCard[] = items.filter((x) => x && typeof x === "object").map(normalizeCard);
  return {
    key,
    title: decode(mod?.title) || key,
    ...(mod?.subtitle ? { subtitle: decode(mod.subtitle) } : {}),
    position: typeof mod?.position === "number" ? mod.position : 999,
    items: cards,
  };
}

export function normalizeTopSearches(raw: unknown): TSection {
  const items = Array.isArray(raw) ? (raw as Raw[]) : [];
  return { key: "top_searches", title: "Top Searches", position: 0, items: items.map(normalizeCard) };
}

export type NormalizedHome = { city: TSection | null; sections: TSection[]; cityTitle: string | null };

export function normalizeLaunch(launch: Raw, topSearches?: TSection | null): NormalizedHome {
  const modules: Raw = launch.modules ?? {};
  const sections: TSection[] = [];
  for (const key of Object.keys(launch)) {
    if (DROP(key) || key === "city_mod") continue;
    const items = launch[key];
    if (!Array.isArray(items) || items.length === 0) continue;
    const section = toSection(key, modules[key], items);
    section.items = section.items.filter((c) => PLAYABLE.has(c.type));
    if (section.items.length) sections.push(section);
  }
  sections.sort((a, b) => a.position - b.position);

  if (topSearches?.items.length) {
    const idx = sections.findIndex((s) => s.key === "new_trending");
    const at = idx >= 0 ? idx + 1 : 0;
    sections.splice(at, 0, { ...topSearches, position: (sections[idx]?.position ?? 0) + 0.5 });
  }

  const cityMod = modules.city_mod;
  const cityItems = launch.city_mod;
  const city = Array.isArray(cityItems) && cityItems.length ? toSection("city_mod", cityMod, cityItems) : null;
  return { city, sections, cityTitle: typeof cityMod?.title === "string" ? decode(cityMod.title) : null };
}
