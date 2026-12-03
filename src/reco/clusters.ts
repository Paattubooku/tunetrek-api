import type { ArtistTaste } from "./taste.js";

/**
 * Group the user's top artists into Daily Mix "taste clusters". Two artists join when one
 * lists the other as similar, or they appear on the same songs, and they share a language.
 * Pure union-find; the biggest clusters by total affinity become Daily Mix 1, 2, ...
 */
export type ClusterArtist = ArtistTaste & { language: string; similar: string[] };
export type Cluster = { artists: ClusterArtist[]; language: string; weight: number };

export function clusterArtists(artists: ClusterArtist[], coPlays: [string, string][], max = 6): Cluster[] {
  const parent = new Map(artists.map((a) => [a.id, a.id]));
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  const byId = new Map(artists.map((a) => [a.id, a]));
  const join = (a: string, b: string) => {
    const A = byId.get(a);
    const B = byId.get(b);
    if (!A || !B || (A.language && B.language && A.language !== B.language)) return;
    parent.set(find(a), find(b));
  };
  for (const a of artists) for (const s of a.similar) join(a.id, s);
  for (const [a, b] of coPlays) join(a, b);

  const groups = new Map<string, ClusterArtist[]>();
  for (const a of artists) {
    const r = find(a.id);
    groups.set(r, [...(groups.get(r) ?? []), a]);
  }
  let clusters: Cluster[] = [...groups.values()].map((g) => {
    const sorted = g.sort((x, y) => y.affinity - x.affinity);
    return { artists: sorted, language: sorted[0]?.language ?? "", weight: sorted.reduce((s, x) => s + x.affinity, 0) };
  });
  clusters.sort((a, b) => b.weight - a.weight);

  // Single artists with little weight fold into the strongest cluster of their language,
  // so we don't make a whole mix from one artist the user played twice.
  const total = clusters.reduce((s, c) => s + c.weight, 0) || 1;
  const kept: Cluster[] = [];
  for (const c of clusters) {
    const small = c.artists.length === 1 && c.weight / total < 0.08;
    const home = small ? kept.find((k) => k.language === c.language) : undefined;
    if (home) {
      home.artists.push(...c.artists);
      home.weight += c.weight;
    } else kept.push(c);
  }
  clusters = kept.sort((a, b) => b.weight - a.weight);
  return clusters.slice(0, max);
}
