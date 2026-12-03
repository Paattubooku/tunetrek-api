/**
 * Migrate users from the old TuneTrek backend (public.users table) to Supabase Auth.
 *
 *   OLD_DB_EXPORT=./old-export.json SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx scripts/migrate-users.ts            # dry run (default, writes nothing)
 *     npx tsx scripts/migrate-users.ts --apply    # actually create users
 *
 * Run it locally, never on Vercel: the service-role key must stay out of the deployed app.
 *
 * Input JSON shape (export from the old DB):
 *   { users: [{ id, username, email?, password_hash? }],
 *     favorites: [{ user_id, item_id, item_type, item }],
 *     recently_played: [{ user_id, song_id, item, played_at }],
 *     playlists: [{ id, user_id, name, items: [{ song_id, item, position }] }] }
 *
 * Passwords: Supabase's admin API accepts a bcrypt `password_hash`. If the old hash is bcrypt
 * ($2a/$2b) it is imported as is; otherwise the user is created without a usable password and
 * must use "forgot password" (listed in the report).
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

type Old = {
  users: { id: string; username: string; email?: string | null; password_hash?: string | null }[];
  favorites: { user_id: string; item_id: string; item_type: string; item: unknown }[];
  recently_played: { user_id: string; song_id: string; item: unknown; played_at?: string }[];
  playlists: { id: string; user_id: string; name: string; items: { song_id: string; item: unknown; position: number }[] }[];
};

const apply = process.argv.includes("--apply");
const file = process.env.OLD_DB_EXPORT;
if (!file) throw new Error("Set OLD_DB_EXPORT to the exported JSON file");
const old = JSON.parse(readFileSync(file, "utf8")) as Old;

const isBcrypt = (h?: string | null) => !!h && /^\$2[aby]\$/.test(h);
const syntheticEmail = (u: string) => `${u.toLowerCase()}@users.tunetrek.invalid`;
const media = /(^|_)media(_|$)|encrypted_media_url|\bmedia_url\b/;
const strip = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(strip)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => !media.test(k))
            .map(([k, x]) => [k, strip(x)]),
        )
      : v;

const report = { users: old.users.length, withBcrypt: 0, needReset: 0, favorites: 0, recent: 0, playlists: 0, errors: [] as string[] };
for (const u of old.users) isBcrypt(u.password_hash) ? report.withBcrypt++ : report.needReset++;

if (!apply) {
  console.log("DRY RUN (no writes):", JSON.stringify(report, null, 2));
  process.exit(0);
}

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required with --apply");
const sb = createClient(url, key, { auth: { persistSession: false } });

const idMap = new Map<string, string>(); // old user id -> new auth uid
for (const u of old.users) {
  const email = u.email?.trim() || syntheticEmail(u.username);
  const { data, error } = await sb.auth.admin.createUser({
    email,
    email_confirm: true,
    ...(isBcrypt(u.password_hash) ? { password_hash: u.password_hash as string } : {}),
  } as Parameters<typeof sb.auth.admin.createUser>[0]);
  if (error || !data.user) {
    report.errors.push(`user ${u.username}: ${error?.message}`);
    continue;
  }
  idMap.set(u.id, data.user.id);
  const p = await sb.from("profiles").insert({ user_id: data.user.id, username: u.username });
  if (p.error) report.errors.push(`profile ${u.username}: ${p.error.message}`);
}

for (const f of old.favorites) {
  const uid = idMap.get(f.user_id);
  if (!uid) continue;
  const { error } = await sb.from("favorites").upsert({ user_id: uid, item_id: f.item_id, item_type: f.item_type, item: strip(f.item) });
  error ? report.errors.push(`fav ${f.item_id}: ${error.message}`) : report.favorites++;
}
for (const r of old.recently_played) {
  const uid = idMap.get(r.user_id);
  if (!uid) continue;
  const { error } = await sb
    .from("recently_played")
    .upsert({ user_id: uid, song_id: r.song_id, item: strip(r.item), ...(r.played_at ? { played_at: r.played_at } : {}) });
  error ? report.errors.push(`recent ${r.song_id}: ${error.message}`) : report.recent++;
}
for (const pl of old.playlists) {
  const uid = idMap.get(pl.user_id);
  if (!uid) continue;
  const { data, error } = await sb.from("user_playlists").insert({ user_id: uid, name: pl.name }).select("id").single();
  if (error || !data) {
    report.errors.push(`playlist ${pl.name}: ${error?.message}`);
    continue;
  }
  report.playlists++;
  if (pl.items.length) {
    const ins = await sb
      .from("user_playlist_items")
      .insert(pl.items.map((i) => ({ playlist_id: data.id, song_id: i.song_id, item: strip(i.item), position: i.position })));
    if (ins.error) report.errors.push(`items ${pl.name}: ${ins.error.message}`);
  }
}
console.log("APPLIED:", JSON.stringify({ ...report, idMapSize: idMap.size }, null, 2));
