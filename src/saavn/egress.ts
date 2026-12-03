import { saavnFetch } from "./client.js";
import { CALLS } from "./endpoints.js";

const TTL_MS = 5 * 60_000;
let cached: { ip: string; at: number } | null = null;
let inflight: Promise<string> | null = null;

/** IP from the `geo=<ip>,CC,...` Set-Cookie JioSaavn returns to a cookie-less call. */
export function ipFromSetCookie(setCookie: string[]): string | null {
  const line = setCookie.find((c) => c.startsWith("geo="));
  if (!line) return null;
  const value = decodeURIComponent(line.split(";")[0]!.slice(4));
  const ip = value.split(",")[0]?.trim();
  return ip || null;
}

async function viaIpify(): Promise<string> {
  const r = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(3000) });
  return ((await r.json()) as { ip: string }).ip;
}

async function discover(): Promise<string> {
  try {
    const r = await saavnFetch(CALLS.launch, {}, { retries: 0 });
    const ip = ipFromSetCookie(r.setCookie);
    if (ip) return ip;
  } catch {
    // fall through to ipify
  }
  return viaIpify();
}

/** The IP JioSaavn sees for this server. Cached 5 min, single-flight. */
export async function getEgressIp(opts: { force?: boolean } = {}): Promise<string> {
  const override = process.env.EGRESS_IP_OVERRIDE;
  if (override) return override;
  if (!opts.force && cached && Date.now() - cached.at < TTL_MS) return cached.ip;
  inflight ??= discover()
    .then((ip) => {
      cached = { ip, at: Date.now() };
      return ip;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function _resetEgressForTests() {
  cached = null;
  inflight = null;
}
