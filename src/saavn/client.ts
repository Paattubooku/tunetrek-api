import pLimit from "p-limit";
import { addSaavnTime } from "../timing.js";
import { ALLOWED_CALLS } from "./endpoints.js";

const BASE = "https://www.jiosaavn.com/api.php";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const limit = pLimit(8);

export class SaavnError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export type SaavnResult<T = unknown> = { data: T; setCookie: string[]; ms: number };

export type SaavnOpts = {
  cookie?: string | undefined;
  ctx?: string;
  apiVersion?: number;
  timeoutMs?: number;
  retries?: number;
};

/**
 * JioSaavn sometimes returns JSON with unescaped inner quotes, e.g. "title":"From "Movie"".
 * Try strict parse first, then repair string values heuristically.
 */
export function parseTolerant(text: string): unknown {
  const t = text.trim().replace(/^﻿/, "");
  try {
    return JSON.parse(t);
  } catch {
    // fall through
  }
  // Escape a double quote that is NOT acting as a JSON delimiter:
  // a delimiter quote is followed (after spaces) by , : } ] or end.
  let out = "";
  let inStr = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i] as string;
    if (ch === "\\" && inStr) {
      out += ch + (t[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === '"') {
      if (!inStr) {
        inStr = true;
        out += ch;
      } else {
        const rest = t.slice(i + 1).match(/^\s*(.)/)?.[1];
        if (rest === undefined || rest === "," || rest === ":" || rest === "}" || rest === "]") {
          inStr = false;
          out += ch;
        } else {
          out += '\\"';
        }
      }
      continue;
    }
    out += ch === "\n" && inStr ? "\\n" : ch;
  }
  return JSON.parse(out);
}

// Circuit breaker: 5 consecutive failures open it for 30 s; callers fall back to stale cache.
let failures = 0;
let openUntil = 0;
export const circuitOpen = () => Date.now() < openUntil;
export function _resetBreakerForTests() {
  failures = 0;
  openUntil = 0;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function once(url: string, cookie: string | undefined, timeoutMs: number) {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json", ...(cookie ? { cookie } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new SaavnError(`network: ${String(e)}`, 0, true);
  }
  if (res.status >= 500) throw new SaavnError(`upstream ${res.status}`, res.status, true);
  if (!res.ok) throw new SaavnError(`upstream ${res.status}`, res.status, false);
  const text = await res.text();
  let data: unknown;
  try {
    data = parseTolerant(text);
  } catch {
    throw new SaavnError("unparseable upstream body", 502, false);
  }
  return { data, setCookie: res.headers.getSetCookie?.() ?? [] };
}

export async function saavnFetch<T = unknown>(
  call: string,
  params: Record<string, string | number | undefined> = {},
  opts: SaavnOpts = {},
): Promise<SaavnResult<T>> {
  if (!ALLOWED_CALLS.has(call)) throw new Error(`__call not allowlisted: ${call}`);
  const qs = new URLSearchParams({
    __call: call,
    api_version: String(opts.apiVersion ?? 4),
    _format: "json",
    _marker: "0",
    ctx: opts.ctx ?? "web6dot0",
  });
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
  const url = `${BASE}?${qs}`;
  const retries = opts.retries ?? 1;
  if (circuitOpen()) throw new SaavnError("circuit_open", 503, false);
  return limit(async () => {
    const t0 = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await once(url, opts.cookie, opts.timeoutMs ?? 5000);
        failures = 0;
        addSaavnTime(Date.now() - t0);
        return { data: r.data as T, setCookie: r.setCookie, ms: Date.now() - t0 };
      } catch (e) {
        if (attempt >= retries || !(e instanceof SaavnError && e.retryable)) {
          if (!(e instanceof SaavnError) || e.status === 0 || e.status >= 500) {
            if (++failures >= 5) {
              openUntil = Date.now() + 30_000;
              failures = 0;
              console.log(JSON.stringify({ counter: "circuit_open" }));
            }
          }
          throw e;
        }
        await sleep(200 + Math.random() * 200);
      }
    }
  });
}
