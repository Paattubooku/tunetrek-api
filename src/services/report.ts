import { randomUUID } from "node:crypto";
import { waitUntil } from "@vercel/functions";

/**
 * Sends unexpected 500s to Sentry with its envelope protocol (no SDK). Off unless SENTRY_DSN is
 * set; Sentry's free Developer plan is enough. Carries the route and requestId, never bodies,
 * headers or tokens.
 */
export function sentryEndpoint(dsn: string | undefined) {
  const m = dsn ? /^https:\/\/([^@/]+)@([^/]+)\/(\d+)$/.exec(dsn.trim()) : null;
  return m ? `https://${m[2]}/api/${m[3]}/envelope/?sentry_key=${m[1]}&sentry_version=7` : null;
}

export function envelope(err: Error, ctx: { requestId?: string; method: string; route: string }) {
  const event_id = randomUUID().replaceAll("-", "");
  const event = {
    event_id,
    timestamp: Date.now() / 1000,
    platform: "node",
    level: "error",
    server_name: process.env.VERCEL_REGION ?? "local",
    environment: process.env.VERCEL_ENV ?? "development",
    release: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7),
    transaction: `${ctx.method} ${ctx.route}`,
    tags: { requestId: ctx.requestId ?? "" },
    exception: { values: [{ type: err.name, value: err.message.slice(0, 500) }] },
    extra: { stack: err.stack?.split("\n").slice(0, 15).join("\n") },
  };
  return [JSON.stringify({ event_id, sent_at: new Date().toISOString() }), '{"type":"event"}', JSON.stringify(event)].join("\n");
}

export function reportError(err: Error, ctx: { requestId?: string; method: string; route: string }) {
  const url = sentryEndpoint(process.env.SENTRY_DSN);
  if (!url) return;
  const send = fetch(url, { method: "POST", body: envelope(err, ctx), signal: AbortSignal.timeout(3000) }).then(
    () => undefined,
    () => undefined,
  );
  try {
    waitUntil(send);
  } catch {
    /* not on Vercel */
  }
}
