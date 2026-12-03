// Phase 0 geo spike. Throwaway: removed once docs/decisions/0001-egress.md is written.
const LAUNCH =
  "https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData&api_version=4&_format=json&_marker=0&ctx=web6dot0";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

type Probe = {
  sent: string;
  status: number;
  ms: number;
  title: string | null;
  setCookieGeo: string | null;
  setCookieNames: string[];
  error?: string;
};

export async function launch(cookie?: string): Promise<Probe & { json?: unknown }> {
  const t0 = Date.now();
  try {
    const res = await fetch(LAUNCH, {
      headers: { "user-agent": UA, accept: "application/json", ...(cookie ? { cookie } : {}) },
      signal: AbortSignal.timeout(8000),
    });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    const geoLine = setCookies.find((c) => c.startsWith("geo="));
    const text = await res.text();
    let title: string | null = null;
    let json: unknown;
    try {
      json = JSON.parse(text);
      title = (json as any)?.modules?.city_mod?.title ?? null;
    } catch {
      title = null;
    }
    return {
      sent: cookie ? "cookie" : "none",
      status: res.status,
      ms: Date.now() - t0,
      title,
      setCookieGeo: geoLine ? decodeURIComponent(geoLine.split(";")[0]!.slice(4)) : null,
      setCookieNames: setCookies.map((c) => c.split("=")[0]!),
      json,
    };
  } catch (e) {
    return {
      sent: cookie ? "cookie" : "none",
      status: 0,
      ms: Date.now() - t0,
      title: null,
      setCookieGeo: null,
      setCookieNames: [],
      error: String(e),
    };
  }
}

const CITIES: Record<string, [string, string]> = {
  Mumbai: ["Maharashtra", "400001"],
  Hyderabad: ["Telangana", "500001"],
  Chennai: ["Tamil Nadu", "600001"],
};

const enc = encodeURIComponent;
const mask = (ip: string | null) => (ip ? ip.replace(/[0-9a-f]+([.:][0-9a-f]+)?$/i, "x") : null);
export function cookieFor(ip: string, city: string): string {
  const [state, pin] = CITIES[city]!;
  return `gdpr_acceptance=true; DL=english; L=english; geo=${enc(ip)}%2CIN%2C${enc(state)}%2C${enc(city)}%2C${pin}`;
}

async function ipify(): Promise<string | null> {
  try {
    const r = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(4000) });
    return ((await r.json()) as { ip: string }).ip;
  } catch {
    return null;
  }
}

export async function spike(rounds = 1) {
  const out: Record<string, unknown>[] = [];
  const ips = new Set<string>();
  for (let i = 0; i < rounds; i++) {
    const base = await launch();
    const fromCookie = base.setCookieGeo?.split(",")[0] ?? null;
    const viaIpify = await ipify();
    const ip = fromCookie ?? viaIpify;
    if (ip) ips.add(ip);
    const row: Record<string, unknown> = {
      i,
      noCookie: { title: base.title, status: base.status, ms: base.ms, geoSetCookie: base.setCookieGeo ? base.setCookieGeo.split(",").slice(1).join(",") : null, cookieNames: base.setCookieNames, error: base.error },
      egressFromSetCookie: mask(fromCookie),
      egressFromIpify: mask(viaIpify),
    };
    if (ip) {
      for (const city of Object.keys(CITIES)) {
        const p = await launch(cookieFor(ip, city));
        row[city] = { title: p.title, matched: !!p.title?.includes(city), status: p.status, ms: p.ms, error: p.error };
      }
    }
    out.push(row);
  }
  return { distinctEgress: ips.size, rounds: out };
}
