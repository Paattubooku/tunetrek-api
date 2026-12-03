import { describe, expect, it } from "vitest";
import { parseLangs, tagStation, untagStation } from "../../src/services/radio.js";

describe("station language tag", () => {
  it("round-trips the raw JioSaavn id (which itself contains ~^~) and languages", () => {
    const raw = "-KF6I2lKuSYLAITAhRVH,JNiPfFbNicc67JBbfmxyYkhp4b2UEmHdg__~^~artist_radio~^~455663";
    const id = tagStation(raw, ["tamil", "english"]);
    expect(untagStation(id)).toEqual({ raw, langs: ["tamil", "english"] });
    expect(untagStation(raw)).toEqual({ raw, langs: [] });
    expect(tagStation(raw, [])).toBe(raw);
  });
  it("only accepts plain language names, deduped, at most 5", () => {
    expect(parseLangs(" Tamil, english,tamil,x,hi;dden,a1,telugu,hindi,kannada,bengali")).toEqual([
      "tamil",
      "english",
      "telugu",
      "hindi",
      "kannada",
    ]);
    expect(parseLangs(undefined)).toEqual([]);
  });
});
