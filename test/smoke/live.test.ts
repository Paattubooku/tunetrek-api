import { describe, expect, it } from "vitest";

const base = process.env.SMOKE_BASE_URL?.replace(/\/$/, "");
const extra: Record<string, string> = process.env.SMOKE_BYPASS ? { "x-vercel-protection-bypass": process.env.SMOKE_BYPASS } : {};
const run = base ? describe : describe.skip;

const get = async (path: string) => {
  const t0 = performance.now();
  const res = await fetch(base + path, { headers: extra });
  return { res, body: (await res.json()) as any, ms: performance.now() - t0 };
};

run("live smoke", () => {
  it("health", async () => {
    const { res, body } = await get("/health");
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
  });

  // Acceptance G1: each city names itself, matched=true, and the three item lists differ.
  it("G1: Mumbai, Hyderabad and Chennai get their own city section", async () => {
    const lists: string[] = [];
    for (const [city, state] of [
      ["Mumbai", "MH"],
      ["Hyderabad", "TG"],
      ["Chennai", "TN"],
    ]) {
      const { res, body } = await get(`/v1/home?city=${city}&state=${state}`);
      expect(res.status).toBe(200);
      expect(body.city.title).toContain(city);
      expect(body.location.matched).toBe(true);
      lists.push(body.city.items.map((i: { id: string }) => i.id).join(","));
    }
    expect(new Set(lists).size).toBe(3);
  });

  it("no media fields anywhere", async () => {
    for (const p of ["/v1/home?city=Chennai", "/v1/search/songs?q=anirudh", "/v1/songs/qbQ0IFxj"]) {
      const res = await fetch(base + p, { headers: extra });
      expect(await res.text()).not.toMatch(/encrypted_media_url|media_preview_url|vlink/);
    }
  });
});
