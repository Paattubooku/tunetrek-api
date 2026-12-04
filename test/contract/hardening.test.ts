import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { onError } from "../../src/middleware/errors.js";
import { dbError } from "../../src/services/errors.js";

afterEach(() => {
  delete process.env.CORS_ORIGINS;
  delete process.env.VERCEL_ENV;
});

describe("security hardening", () => {
  it("every response carries the baseline security headers", async () => {
    const res = await createApp().request("/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("errors carry the security headers too", async () => {
    const res = await createApp().request("/nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("production never allows a localhost origin, previews still do", async () => {
    process.env.CORS_ORIGINS = "https://tunetrek-frontend.vercel.app,http://localhost:5173";
    process.env.VERCEL_ENV = "production";
    const prod = await createApp().request("/health", { headers: { origin: "http://localhost:5173" } });
    expect(prod.headers.get("access-control-allow-origin")).toBeNull();
    const site = await createApp().request("/health", { headers: { origin: "https://tunetrek-frontend.vercel.app" } });
    expect(site.headers.get("access-control-allow-origin")).toBe("https://tunetrek-frontend.vercel.app");
  });

  it("database errors reach the logs, not the client", async () => {
    const app = new Hono();
    app.get("/x", () => {
      throw dbError({ message: 'relation "secret_table" does not exist', code: "42P01" }, "playlist");
    });
    app.onError(onError);
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => logs.push(m);
    try {
      const res = await app.request("/x");
      const body = (await res.json()) as { detail: string };
      expect(res.status).toBe(502);
      expect(body.detail).not.toContain("secret_table");
      expect(body.detail).toContain("playlist");
      expect(logs.join("\n")).toContain("secret_table");
    } finally {
      console.log = orig;
    }
  });

  it("login allows 5 attempts per minute per IP, then 429 with Retry-After", async () => {
    const app = createApp();
    const attempt = (ip: string) =>
      app.request("/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ip },
        body: JSON.stringify({ identifier: "someone", password: "secret123" }),
      });
    for (let i = 0; i < 5; i++) expect((await attempt("10.1.1.1")).status).not.toBe(429);
    const blocked = await attempt("10.1.1.1");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    // another client is unaffected
    expect((await attempt("10.1.1.2")).status).not.toBe(429);
  });

  it("register and forgot-password are limited to 3 per minute per IP", async () => {
    const app = createApp();
    for (const [path, body] of [
      ["/v1/auth/register", { username: "abc", email: "a@b.co", password: "longenough1" }],
      ["/v1/auth/forgot-password", { email: "a@b.co" }],
    ] as const) {
      const send = () =>
        app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json", "x-real-ip": "10.2.2.2" },
          body: JSON.stringify(body),
        });
      for (let i = 0; i < 3; i++) expect((await send()).status).not.toBe(429);
      expect((await send()).status).toBe(429);
    }
  });
});
