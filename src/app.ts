import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { authRateLimit, cors, rateLimit, requestId, securityHeaders } from "./middleware/core.js";
import { onError, onNotFound, problem } from "./middleware/errors.js";
import { catalogRoutes } from "./routes/catalog.js";
import { homeRoutes } from "./routes/home.js";
import { importRoutes, publicImportRoutes } from "./routes/import.js";
import { radioRoutes } from "./routes/radio.js";
import { recoRoutes } from "./routes/reco.js";
import { searchRoutes } from "./routes/search.js";
import { publicUserRoutes, userRoutes } from "./routes/user.js";
import type { AppEnv } from "./routes/util.js";

export function createApp() {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success)
        return problem(c, 400, "Bad Request", result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    },
  });
  app.use("*", requestId);
  app.use("*", securityHeaders);
  app.use("*", cors);
  app.use("*", compress());
  app.use("/v1/*", etag());
  app.use("/v1/*", rateLimit);
  // Stricter limits where guessing or spam is possible (on top of the general limit).
  app.use("/v1/auth/login", authRateLimit("login", 5));
  app.use("/v1/auth/register", authRateLimit("register", 3));
  app.use("/v1/auth/forgot-password", authRateLimit("forgot", 3));
  app.use("/v1/auth/username-available", authRateLimit("username", 30));
  app.use("/v1/me/password", authRateLimit("password", 5));
  // One upload per Apple Music list; a code is 144 random bits, so this only curbs spam.
  app.use("/v1/import/*", authRateLimit("import", 40));
  app.get("/health", (c) => c.json({ ok: true, version: "2.0.0", region: process.env.VERCEL_REGION ?? "local" }));
  app.route("/", homeRoutes);
  app.route("/", searchRoutes);
  app.route("/", catalogRoutes);
  app.route("/", radioRoutes);
  app.route("/", publicUserRoutes);
  app.route("/", userRoutes as never);
  app.route("/", publicImportRoutes);
  app.route("/", importRoutes as never);
  app.route("/", recoRoutes as never);
  app.doc("/openapi.json", {
    openapi: "3.0.3",
    info: {
      title: "TuneTrek API",
      version: "2.0.0",
      description: "Normalised JioSaavn catalog with city-personalised home. Metadata only: no audio, no lyrics.",
    },
  });
  app.get("/docs", Scalar({ url: "/openapi.json" }));
  app.onError(onError);
  app.notFound(onNotFound);
  return app;
}
