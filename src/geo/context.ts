import { defaultLanguagesForState, parseLang } from "./languages.js";
import { pinFor, stateCodeForCity, stateName } from "./regions-in.js";

export type GeoContext = {
  countryCode: string;
  stateCode: string;
  state: string;
  city: string;
  pin: string;
  lat?: string;
  lon?: string;
  source: "query" | "headers" | "default";
};

export type GeoInput = {
  query: { city?: string | undefined; state?: string | undefined };
  header: (name: string) => string | undefined;
  defaults?: { city?: string | undefined; stateCode?: string | undefined; pin?: string | undefined };
};

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const clean = (s: string | undefined) =>
  s
    ? s
        .trim()
        .replace(/[^\p{L}\p{N} .'-]/gu, "")
        .slice(0, 60)
    : "";
const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export function resolveGeo(input: GeoInput): GeoContext {
  const d = { city: input.defaults?.city ?? "Chennai", stateCode: input.defaults?.stateCode ?? "TN", pin: input.defaults?.pin ?? "600001" };

  const qCity = clean(input.query.city);
  if (qCity) {
    const code = (input.query.state ?? stateCodeForCity(qCity) ?? "").toUpperCase();
    const state = stateName(code) ?? clean(input.query.state);
    return { countryCode: "IN", stateCode: code, state: state || "", city: titleCase(qCity), pin: pinFor(qCity), source: "query" };
  }

  const hCity = clean(safeDecode(input.header("x-vercel-ip-city") ?? ""));
  if (hCity) {
    const country = (input.header("x-vercel-ip-country") ?? "IN").toUpperCase();
    const code = (input.header("x-vercel-ip-country-region") ?? "").toUpperCase();
    return {
      countryCode: country,
      stateCode: code,
      state: country === "IN" ? (stateName(code) ?? "") : code,
      city: hCity,
      pin: pinFor(hCity, input.header("x-vercel-ip-postal-code")),
      ...(input.header("x-vercel-ip-latitude")
        ? { lat: input.header("x-vercel-ip-latitude") as string, lon: input.header("x-vercel-ip-longitude") ?? "" }
        : {}),
      source: "headers",
    };
  }
  return {
    countryCode: "IN",
    stateCode: d.stateCode,
    state: stateName(d.stateCode) ?? "Tamil Nadu",
    city: d.city,
    pin: d.pin,
    source: "default",
  };
}

/** A user-selected ?lang always wins; state defaults apply only when it is absent. */
export function resolveLanguages(langParam: string | undefined, geo: GeoContext): string[] {
  return parseLang(langParam) ?? defaultLanguagesForState(geo.state);
}

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
export const cityKey = (g: GeoContext) => `${slug(g.state)}:${slug(g.city)}`;
export const langKey = (langs: string[]) => [...langs].sort().join(",");
