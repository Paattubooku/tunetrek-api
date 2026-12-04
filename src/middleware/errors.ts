import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { SaavnError } from "../saavn/client.js";
import { HttpError } from "../services/errors.js";
import { reportError } from "../services/report.js";

const TITLES: Record<number, string> = {
  400: "Bad Request",
  404: "Not Found",
  429: "Too Many Requests",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

export function problem(c: Context, status: number, title: string, detail?: string) {
  const body = { type: "about:blank", title, status, ...(detail ? { detail } : {}), requestId: c.get("requestId") };
  return c.body(JSON.stringify(body), status as 400, { "content-type": "application/problem+json", "cache-control": "no-store" });
}

export function onError(err: Error, c: Context) {
  if (err instanceof HttpError) {
    if (err.internal)
      console.log(JSON.stringify({ level: "warn", requestId: c.get("requestId"), status: err.status, detail: err.internal }));
    return problem(c, err.status, err.title ?? TITLES[err.status] ?? "Error", err.message);
  }
  if (err instanceof HTTPException) return problem(c, err.status, TITLES[err.status] ?? "Error", err.message);
  if (err instanceof SaavnError) {
    console.log(JSON.stringify({ counter: "saavn_error", status: err.status, requestId: c.get("requestId") }));
    return problem(
      c,
      err.status === 503 ? 503 : 502,
      TITLES[err.status === 503 ? 503 : 502] ?? "Bad Gateway",
      "Upstream catalog is unavailable",
    );
  }
  console.log(JSON.stringify({ level: "error", requestId: c.get("requestId"), message: err.message }));
  reportError(err, { requestId: c.get("requestId"), method: c.req.method, route: c.req.routePath });
  return problem(c, 500, "Internal Server Error");
}

export const onNotFound = (c: Context) => problem(c, 404, "Not Found", "No such route");
