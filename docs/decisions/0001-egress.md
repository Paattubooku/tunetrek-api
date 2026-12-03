# 0001: Egress strategy (Phase 0 result)

**Date:** 2026-12-03 · **Status:** accepted · **Decision:** continue as written in PRD §7 (per-user geo cookie using the server's own egress IP). No fallback needed.

## What was run
A throwaway Vercel function (Hobby, region `bom1`, deployment from branch `phase-0-spike`) called `webapi.getLaunchData` and
logged `city_mod.title`, the `Set-Cookie: geo` value and the egress IP (masked in output). 3 rounds in one request.

## Results (all from `bom1`)
| Probe | Result |
|---|---|
| No cookie | `What's Hot In Mumbai` (JioSaavn places Vercel's bom1 IP in Mumbai) |
| `Set-Cookie` on `api.php` | **Yes**: `geo=<ip>,IN,Maharashtra,Mumbai,400017` is returned, plus `mm_latlong`, `B`, `CT`, `CH`, `_pl`, `DL` |
| Egress IP from `Set-Cookie` vs ipify | identical in all 3 rounds → `Set-Cookie` is the primary source (answers PRD Q2), ipify the fallback |
| Cookie with egress IP + Mumbai / Hyderabad / Chennai | `What's Hot In Mumbai` / `Hyderabad` / `Chennai`, all `matched` (answers Q1) |
| Egress IP changes | 1 distinct IP across 3 rounds (one warm instance). The 20-sample / 10-minute run was **not** done; instead the design is robust to a change: `getEgressIp` caches 5 min and a city mismatch triggers one forced refresh + retry (PRD §7.4) |
| Latency | launch call 245-830 ms from bom1 |

## Extra findings during Phase 1 (verified live, from a non-Vercel IP too)
- **An empty PIN silently drops `city_mod`.** The cookie must always carry a PIN; the value is ignored (`000000` works). Implemented as `pinFor()`.
- **Small cities have their own section** (Coimbatore → `What's Hot In Coimbatore`), answers PRD Q4: no mapping to a big city is needed.
- The cookie was honoured even from the sandbox's non-Vercel egress IP, so the "IP must match" rule is the real constraint, not data-centre blocking.

## Runtime Cache on Hobby
Not verified (no way to inspect billing behaviour here). Per §3.1 it is **skipped**. Cache = L1 in-memory LRU + CDN `s-maxage` + optional Upstash (`CACHE_DRIVER=upstash`, only when URL/token are set).
