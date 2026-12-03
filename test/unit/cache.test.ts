import { describe, expect, it, vi } from "vitest";
import { cached } from "../../src/cache/index.js";

describe("cached", () => {
  it("single-flights concurrent misses", async () => {
    const fn = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return "v";
    });
    const rs = await Promise.all([cached("k1", 60, fn), cached("k1", 60, fn), cached("k1", 60, fn)]);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(rs.map((r) => r.value)).toEqual(["v", "v", "v"]);
  });
  it("hits after a miss", async () => {
    const fn = vi.fn(async () => 1);
    expect((await cached("k2", 60, fn)).status).toBe("miss");
    expect((await cached("k2", 60, fn)).status).toBe("hit");
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("serves stale and revalidates in the background (SWR)", async () => {
    let n = 0;
    const fn = async () => ++n;
    await cached("k3", 0.05, fn, { swr: 60 });
    await new Promise((r) => setTimeout(r, 80));
    const r = await cached("k3", 0.05, fn, { swr: 60 });
    expect(r).toMatchObject({ value: 1, status: "stale" });
    await new Promise((r) => setTimeout(r, 20));
    expect((await cached("k3", 60, fn)).value).toBe(2);
  });
  it("serves stale on error with a warning, throws when nothing cached", async () => {
    await cached("k4", 0.01, async () => "old");
    await new Promise((r) => setTimeout(r, 30));
    const r = await cached("k4", 0.01, async () => {
      throw new Error("boom");
    });
    expect(r).toMatchObject({ value: "old", status: "stale-error" });
    expect(r.warning).toBeTruthy();
    await expect(
      cached("k5", 60, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
  it("honours a per-value ttl (short ttl for mismatched feeds)", async () => {
    const fn = vi.fn(async () => ({ matched: false }));
    await cached("k6", 3600, fn, { ttlFor: (v) => (v.matched ? 3600 : 0.01) });
    await new Promise((r) => setTimeout(r, 30));
    await cached("k6", 3600, fn, { ttlFor: (v) => (v.matched ? 3600 : 0.01) });
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
