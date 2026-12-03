export const KNOWN_LANGUAGES = [
  "hindi",
  "english",
  "punjabi",
  "tamil",
  "telugu",
  "marathi",
  "gujarati",
  "bengali",
  "kannada",
  "bhojpuri",
  "malayalam",
  "urdu",
  "haryanvi",
  "rajasthani",
  "odia",
  "assamese",
] as const;
const KNOWN = new Set<string>(KNOWN_LANGUAGES);

/** Default languages per state, used only when the caller did not pass ?lang. */
const BY_STATE: Record<string, string[]> = {
  "Tamil Nadu": ["tamil", "english"],
  Puducherry: ["tamil", "english"],
  Telangana: ["telugu", "english"],
  "Andhra Pradesh": ["telugu", "english"],
  Karnataka: ["kannada", "english"],
  Kerala: ["malayalam", "english"],
  Maharashtra: ["hindi", "marathi", "english"],
  Gujarat: ["gujarati", "hindi", "english"],
  Punjab: ["punjabi", "hindi", "english"],
  "West Bengal": ["bengali", "hindi", "english"],
  Bihar: ["hindi", "bhojpuri", "english"],
  Haryana: ["haryanvi", "hindi", "english"],
  Rajasthan: ["rajasthani", "hindi", "english"],
  Odisha: ["odia", "hindi", "english"],
  Assam: ["assamese", "hindi", "english"],
};
export const defaultLanguagesForState = (state: string): string[] => BY_STATE[state] ?? ["hindi", "english"];

/** Parse ?lang=tamil,english → validated, deduped, max 5. Returns null if absent. */
export function parseLang(input: string | undefined): string[] | null {
  if (!input) return null;
  const out: string[] = [];
  for (const raw of input.split(",")) {
    const l = raw.trim().toLowerCase();
    if (KNOWN.has(l) && !out.includes(l)) out.push(l);
    if (out.length === 5) break;
  }
  return out.length ? out : null;
}
