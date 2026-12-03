import { describe, expect, it } from "vitest";
import { cityKey, langKey, resolveGeo, resolveLanguages } from "../../src/geo/context.js";
import { defaultLanguagesForState, parseLang } from "../../src/geo/languages.js";
import { pinFor, REGIONS_IN, stateName } from "../../src/geo/regions-in.js";
import { buildCookie } from "../../src/saavn/cookies.js";
import { cityMatches } from "../../src/saavn/normalize/home.js";

const hdr = (h: Record<string, string>) => (n: string) => h[n];

describe("buildCookie", () => {
  const geo = { countryCode: "IN", state: "Tamil Nadu", city: "Chennai", pin: "600001" };
  it("keeps IPv4 dots and encodes commas", () => {
    const c = buildCookie("49.206.118.191", geo, "tamil,english");
    expect(c).toContain("geo=49.206.118.191%2CIN%2CTamil%20Nadu%2CChennai%2C600001");
    expect(c).not.toContain("49:206");
    expect(c).toContain("L=tamil%2Cenglish");
  });
  it("keeps IPv6 colons URL-encoded, never swapping", () => {
    expect(buildCookie("2401:4900::1", geo, "hindi")).toContain("geo=2401%3A4900%3A%3A1%2CIN");
  });
  it("adds mm_latlong only with coordinates", () => {
    expect(buildCookie("1.1.1.1", geo, "hindi")).not.toContain("mm_latlong");
    expect(buildCookie("1.1.1.1", { ...geo, lat: "13.0", lon: "80.2" }, "hindi")).toContain("mm_latlong=13.0%2C80.2");
  });
});

describe("regions", () => {
  it("covers Telangana under TG and TS", () => {
    expect(stateName("TG")).toBe("Telangana");
    expect(stateName("TS")).toBe("Telangana");
  });
  it("covers every state and UT", () => {
    const names = new Set(Object.values(REGIONS_IN));
    expect(names.size).toBeGreaterThanOrEqual(36);
    for (const n of ["Tamil Nadu", "Maharashtra", "Delhi", "Ladakh", "Puducherry", "Lakshadweep"]) expect(names.has(n)).toBe(true);
  });
  it("always yields a pin (empty pin drops city_mod upstream)", () => {
    expect(pinFor("Unknownville")).toBe("000000");
    expect(pinFor("Mumbai")).toBe("400001");
    expect(pinFor("Pune", "411014")).toBe("411014");
  });
});

describe("languages", () => {
  it("validates, dedupes and caps at 5", () => {
    expect(parseLang("Tamil, english,tamil,klingon")).toEqual(["tamil", "english"]);
    expect(parseLang("hindi,english,tamil,telugu,kannada,malayalam")).toHaveLength(5);
    expect(parseLang(undefined)).toBeNull();
    expect(parseLang("klingon")).toBeNull();
  });
  it("user lang beats state defaults", () => {
    const geo = resolveGeo({ query: { city: "Hyderabad", state: "TG" }, header: () => undefined });
    expect(resolveLanguages("tamil,english", geo)).toEqual(["tamil", "english"]);
    expect(resolveLanguages(undefined, geo)).toEqual(defaultLanguagesForState("Telangana"));
  });
});

describe("resolveGeo", () => {
  it("query override wins over headers", () => {
    const g = resolveGeo({ query: { city: "hyderabad", state: "TG" }, header: hdr({ "x-vercel-ip-city": "Mumbai" }) });
    expect(g).toMatchObject({ city: "Hyderabad", state: "Telangana", source: "query", pin: "500001" });
  });
  it("decodes Vercel city header and maps region", () => {
    const g = resolveGeo({
      query: {},
      header: hdr({ "x-vercel-ip-city": "Bengaluru", "x-vercel-ip-country": "IN", "x-vercel-ip-country-region": "KA" }),
    });
    expect(g).toMatchObject({ city: "Bengaluru", state: "Karnataka", source: "headers" });
    const u = resolveGeo({
      query: {},
      header: hdr({ "x-vercel-ip-city": "M%C3%BCnchen", "x-vercel-ip-country": "DE", "x-vercel-ip-country-region": "BY" }),
    });
    expect(u.city).toBe("München");
  });
  it("falls back to Chennai", () => {
    expect(resolveGeo({ query: {}, header: () => undefined })).toMatchObject({
      city: "Chennai",
      stateCode: "TN",
      pin: "600001",
      source: "default",
    });
  });
  it("cache keys are stable", () => {
    const g = resolveGeo({ query: { city: "Chennai", state: "TN" }, header: () => undefined });
    expect(cityKey(g)).toBe("tamil-nadu:chennai");
    expect(langKey(["tamil", "english"])).toBe("english,tamil");
  });
});

describe("cityMatches", () => {
  it("is case and diacritics insensitive", () => {
    expect(cityMatches("What's Hot In Chennai", "chennai")).toBe(true);
    expect(cityMatches("What's Hot In Mumbai", "Chennai")).toBe(false);
    expect(cityMatches("What's Hot In Pondichéry", "Pondichery")).toBe(true);
    expect(cityMatches(null, "Chennai")).toBe(false);
  });
});
