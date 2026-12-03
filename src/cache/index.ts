import { Redis } from "@upstash/redis";
import { waitUntil } from "@vercel/functions";
import { LRUCache } from "lru-cache";

type Entry<T> = { v: T; t: number; ttl: number; swr: number };
export type CacheStatus = "hit" | "miss" | "stale" | "stale-error";
export type Cached<T> = { value: T; status: CacheStatus; warning?: string };
export type CacheOpts<T = unknown> = { swr?: number; ttlFor?: (v: T) => number };

const MAX_STALE_MS = 24 * 3600_000;
const l1 = new LRUCache<string, Entry<unknown>>({
  max: 500,
  maxSize: 50 * 1024 * 1024,
  sizeCalculation: (e) => Math.max(1, JSON.stringify(e.v).length),
});
const inflight = new Map<string, Promise<unknown>>();

let redis: Redis | null | undefined;
function l2(): Redis | null {
  if (redis !== undefined) return redis;
  const driver = process.env.CACHE_DRIVER ?? "upstash";
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  redis = driver === "upstash" && url && token ? new Redis({ url, token }) : null;
  return redis;
}

const fresh = (e: Entry<unknown>, now: number) => now - e.t < e.ttl * 1000;
const withinSwr = (e: Entry<unknown>, now: number) => now - e.t < (e.ttl + e.swr) * 1000;

async function read<T>(key: string): Promise<Entry<T> | undefined> {
  const hit = l1.get(key) as Entry<T> | undefined;
  if (hit) return hit;
  const r = l2();
  if (!r) return undefined;
  try {
    const e = await r.get<Entry<T>>(key);
    if (e) l1.set(key, e);
    return e ?? undefined;
  } catch {
    return undefined;
  }
}

async function write<T>(key: string, e: Entry<T>) {
  l1.set(key, e);
  const r = l2();
  if (!r) return;
  try {
    await r.set(key, e, { ex: Math.ceil(MAX_STALE_MS / 1000) });
  } catch {
    // L2 is best-effort
  }
}

function refresh<T>(key: string, ttl: number, swr: number, fn: () => Promise<T>, ttlFor?: (v: T) => number): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = fn()
    .then(async (v) => {
      await write(key, { v, t: Date.now(), ttl: ttlFor ? ttlFor(v) : ttl, swr });
      return v;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function background(p: Promise<unknown>) {
  const safe = p.catch(() => undefined);
  try {
    waitUntil(safe);
  } catch {
    // not on Vercel: promise just runs
  }
}

/**
 * L1 LRU → L2 (Upstash, optional) → origin, with single-flight, stale-while-revalidate and
 * stale-if-error (any copy up to 24 h old, flagged with a warning).
 */
export async function cached<T>(key: string, ttlSec: number, fn: () => Promise<T>, opts: CacheOpts<T> = {}): Promise<Cached<T>> {
  const swr = opts.swr ?? 0;
  const now = Date.now();
  const e = await read<T>(key);
  if (e && fresh(e, now)) return { value: e.v, status: "hit" };
  if (e && swr > 0 && withinSwr(e, now)) {
    background(refresh(key, ttlSec, swr, fn, opts.ttlFor));
    return { value: e.v, status: "stale" };
  }
  try {
    const v = await refresh(key, ttlSec, swr, fn, opts.ttlFor);
    return { value: v, status: "miss" };
  } catch (err) {
    const old = e ?? (await read<T>(key));
    if (old && now - old.t < MAX_STALE_MS) {
      return { value: old.v, status: "stale-error", warning: "Served from cache: JioSaavn is currently failing." };
    }
    throw err;
  }
}

export const _clearCacheForTests = () => {
  l1.clear();
  inflight.clear();
};
