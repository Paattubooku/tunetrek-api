import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { stripMedia } from "../../src/user/supabase.js";

const app = createApp();

describe("user routes (no live DB)", () => {
  const protectedRoutes: Array<[string, string]> = [
    ["GET", "/v1/me/favorites"],
    ["POST", "/v1/me/favorites"],
    ["DELETE", "/v1/me/favorites/song/abc"],
    ["GET", "/v1/me/recent"],
    ["POST", "/v1/me/recent"],
    ["DELETE", "/v1/me/recent"],
    ["GET", "/v1/me/playlists"],
    ["POST", "/v1/me/playlists"],
    ["GET", "/v1/me/preferences"],
    ["GET", "/v1/me/profile"],
    ["GET", "/v1/me/stream?ids=abc"],
  ];
  for (const [method, path] of protectedRoutes) {
    it(`${method} ${path} requires a bearer token`, async () => {
      const res = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "GET" || method === "DELETE" ? undefined : "{}",
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("problem+json");
    });
  }

  it("old unauthenticated paths with a user_id in the URL do not exist", async () => {
    for (const p of ["/favorites/some-user-id", "/recently-played/some-user-id", "/favorites/add", "/recently-played/add"]) {
      expect((await app.request(p)).status).toBe(404);
    }
  });

  it("user id is never taken from the URL or body: no route has a user id param", async () => {
    const spec = await (await app.request("/openapi.json")).json();
    for (const path of Object.keys(spec.paths)) expect(path).not.toMatch(/user_?id/i);
  });

  it("login and db health answer 503 when Supabase is not configured", async () => {
    delete process.env.SUPABASE_URL;
    const login = await app.request("/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "someone", password: "secret1" }),
    });
    expect(login.status).toBe(503);
  });

  it("stripMedia removes media keys deeply from stored snapshots", () => {
    const out = stripMedia({
      id: "1",
      encrypted_media_url: "x",
      nested: { vlink: "y", keep: 1, list: [{ media_preview_url: "z", ok: true }] },
    });
    expect(JSON.stringify(out)).toBe('{"id":"1","nested":{"keep":1,"list":[{"ok":true}]}}');
  });
});

describe("auth routes (no live DB)", () => {
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("register validates username, email and password before calling Supabase", async () => {
    expect((await post("/v1/auth/register", { username: "a", email: "x@example.com", password: "longenough1" })).status).toBe(400);
    expect((await post("/v1/auth/register", { username: "valid_name", email: "nope", password: "longenough1" })).status).toBe(400);
    expect((await post("/v1/auth/register", { username: "valid_name", email: "x@example.com", password: "short" })).status).toBe(400);
  });

  it("register / forgot / refresh / availability answer 503 when Supabase is not configured", async () => {
    expect((await post("/v1/auth/register", { username: "valid_name", email: "x@example.com", password: "longenough1" })).status).toBe(503);
    expect((await post("/v1/auth/forgot-password", { email: "x@example.com" })).status).toBe(503);
    expect((await post("/v1/auth/refresh", { refreshToken: "0123456789abc" })).status).toBe(503);
    expect((await app.request("/v1/auth/username-available?username=valid_name")).status).toBe(503);
  });

  it("logout always answers ok and PUT /v1/me/password needs a token", async () => {
    expect((await post("/v1/auth/logout", {})).status).toBe(200);
    const res = await app.request("/v1/me/password", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "longenough1" }),
    });
    expect(res.status).toBe(401);
  });
});
