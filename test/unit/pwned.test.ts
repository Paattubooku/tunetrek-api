import { createHash } from "node:crypto";
import { HttpResponse, http } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { isPwned } from "../../src/user/pwned.js";
import { server } from "../helpers.js";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const sha = (p: string) => createHash("sha1").update(p).digest("hex").toUpperCase();
const seenPrefixes: string[] = [];

function hibp(knownPasswords: string[], status = 200) {
  server.use(
    http.get("https://api.pwnedpasswords.com/range/:prefix", ({ params }) => {
      seenPrefixes.push(String(params.prefix));
      if (status !== 200) return new HttpResponse(null, { status });
      const rows = knownPasswords.map((p) => `${sha(p).slice(5)}:42`);
      rows.push("0000000000000000000000000000000000A:0"); // a padding row
      return new HttpResponse(rows.join("\r\n"), { headers: { "content-type": "text/plain" } });
    }),
  );
}

describe("isPwned (HIBP k-anonymity)", () => {
  it("flags a breached password", async () => {
    hibp(["password123"]);
    expect(await isPwned("password123")).toBe(true);
  });

  it("passes a password that isn't in the range", async () => {
    hibp(["password123"]);
    expect(await isPwned("correct horse battery staple 91")).toBe(false);
  });

  it("only ever sends the first 5 hash characters", async () => {
    seenPrefixes.length = 0;
    hibp([]);
    await isPwned("my secret");
    expect(seenPrefixes).toEqual([sha("my secret").slice(0, 5)]);
  });

  it("fails open when the service errors", async () => {
    hibp([], 503);
    expect(await isPwned("password123")).toBe(false);
  });
});
