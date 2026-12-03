import type { TArtistRef, TImage } from "../../schemas/index.js";

const NAMED: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };

export function decode(s: unknown): string {
  if (typeof s !== "string") return "";
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

export const https = (u: string) => u.replace(/^http:\/\//, "https://");

/** Upgrade any NxN thumbnail to the three sizes we serve. */
export function image(raw: unknown): TImage {
  const u = typeof raw === "string" ? https(raw) : "";
  const at = (size: number) =>
    u ? u.replace(/-?\b\d{2,3}x\d{2,3}(?=\.\w+$)/, (m) => `${m.startsWith("-") ? "-" : ""}${size}x${size}`) : "";
  return { small: at(50), medium: at(150), large: at(500) };
}

export function bool(v: unknown): boolean {
  return v === true || v === "1" || v === 1 || v === "true";
}

type Raw = Record<string, any>;

export function artistRef(a: Raw): TArtistRef {
  return {
    id: String(a.id ?? ""),
    name: decode(a.name),
    ...(a.role ? { role: String(a.role) } : {}),
    ...(a.image ? { image: image(a.image) } : {}),
    permaUrl: https(String(a.perma_url ?? "")),
  };
}

/** artistMap is an object (artists/primary_artists/featured_artists) or [] / missing. */
export function artistsFrom(info: Raw | undefined): TArtistRef[] {
  const map = info?.artistMap;
  if (!map || Array.isArray(map)) return [];
  const list: Raw[] = map.primary_artists?.length ? map.primary_artists : (map.artists ?? []);
  const seen = new Set<string>();
  return list.filter((a) => a?.id && !seen.has(a.id) && seen.add(a.id)).map(artistRef);
}
