import { type Cached, cached } from "../cache/index.js";
import { cityKey, type GeoContext, langKey } from "../geo/context.js";
import { pinFor, stateHub } from "../geo/regions-in.js";
import { saavnFetch } from "../saavn/client.js";
import { buildCookie, langCookie } from "../saavn/cookies.js";
import { getEgressIp } from "../saavn/egress.js";
import { CALLS } from "../saavn/endpoints.js";
import { cityMatches, normalizeLaunch, normalizeTopSearches } from "../saavn/normalize/home.js";
import type { THome, TSection } from "../schemas/index.js";

type Raw = Record<string, any>;
export type LaunchResult = { launch: Raw; matched: boolean | null };

export const HOME_TTL = 20 * 60;
export const MISMATCH_TTL = 120;

function log(o: Record<string, unknown>) {
  console.log(JSON.stringify(o));
}

/** Fetch launch data with a per-user geo cookie, verify the city, retry once on mismatch (§7.4). */
export async function fetchLaunch(geo: GeoContext, langs: string[]): Promise<LaunchResult> {
  const lang = langs.join(",");
  const go = async (force: boolean, g: GeoContext = geo) => {
    const ip = await getEgressIp({ force });
    const cookie = buildCookie(ip, g, lang);
    const r = await saavnFetch<Raw>(CALLS.launch, {}, { cookie });
    return r.data;
  };
  let data = await go(false);
  let title: string | null = data.modules?.city_mod?.title ?? null;
  // JioSaavn may publish no city_mod outside India: nothing to verify then.
  if (!title && geo.countryCode !== "IN") return { launch: data, matched: null };
  let matched = cityMatches(title, geo.city);
  if (!matched) {
    data = await go(true);
    title = data.modules?.city_mod?.title ?? null;
    matched = cityMatches(title, geo.city);
  }
  log({ counter: matched ? "geo_match" : "geo_mismatch", requested: geo.city, got: title });
  // No city section at all for this place (suburbs such as Tambaram): use the state's main city,
  // so Home still shows e.g. "What's Hot In Chennai" instead of nothing.
  const hub = stateHub(geo.stateCode);
  if (!title && hub && hub.toLowerCase() !== geo.city.toLowerCase()) {
    const alt = await go(false, { ...geo, city: hub, pin: pinFor(hub) }).catch(() => null);
    const altTitle: string | null = alt?.modules?.city_mod?.title ?? null;
    if (alt && cityMatches(altTitle, hub)) {
      log({ counter: "geo_hub_fallback", requested: geo.city, got: altTitle });
      return { launch: alt, matched: false };
    }
  }
  return { launch: data, matched };
}

async function topSearches(langs: string[]): Promise<TSection> {
  // Same language cookie as the launch data; without it JioSaavn returns the pan-India (mostly Hindi) list.
  const r = await saavnFetch<unknown>(CALLS.topSearches, {}, langs.length ? { cookie: langCookie(langs.join(",")) } : {});
  return normalizeTopSearches(r.data);
}

async function buildHome(geo: GeoContext, langs: string[]): Promise<THome> {
  const [{ launch, matched }, top] = await Promise.all([fetchLaunch(geo, langs), topSearches(langs).catch(() => null)]);
  const n = normalizeLaunch(launch, top);
  return {
    location: { city: geo.city, state: geo.state, matched, source: geo.source },
    city: n.city,
    sections: n.sections,
    updatedAt: new Date().toISOString(),
  };
}

export function getHome(geo: GeoContext, langs: string[]): Promise<Cached<THome>> {
  const key = `v2:home:${cityKey(geo)}:${langKey(langs)}`;
  return cached(key, HOME_TTL, () => buildHome(geo, langs), {
    swr: 10 * 60,
    ttlFor: (h) => (h.location.matched === false ? MISMATCH_TTL : HOME_TTL),
  });
}
