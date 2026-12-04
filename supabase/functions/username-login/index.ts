import { createClient } from "npm:@supabase/supabase-js@2";

// Username-or-email login. Runs with the platform-provided service key so the API never needs it.
// Always answers with the same generic 401 so usernames/emails cannot be enumerated, and 429 after
// 10 failed attempts on one account within 15 minutes (see migration 20261205000000_login_guard).
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: { identifier?: unknown; password?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const { identifier, password } = body;
  if (typeof identifier !== "string" || typeof password !== "string" || identifier.length < 3 || identifier.length > 254 || password.length < 6 || password.length > 200) {
    return json({ error: "bad_request" }, 400);
  }
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let email = identifier.trim();
  // Failures are counted per account (the e-mail once known), so switching between username and
  // e-mail doesn't reset the count. 10 failures in 15 minutes → 429, whoever calls this function.
  let account = email.toLowerCase();
  const fail = async () => {
    await admin.rpc("login_record", { p_account: account, p_ok: false });
    return json({ error: "invalid_credentials" }, 401);
  };
  if (!email.includes("@")) {
    const { data } = await admin.from("profiles").select("user_id").eq("username", email).maybeSingle();
    if (!data) return fail();
    const u = await admin.auth.admin.getUserById(data.user_id);
    email = u.data.user?.email ?? "";
    if (!email) return fail();
    account = email.toLowerCase();
  }
  const { data: blocked } = await admin.rpc("login_blocked", { p_account: account });
  if (blocked === true) return json({ error: "too_many_attempts" }, 429);
  const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ email, password });
  if (error || !data.session) return fail();
  await admin.rpc("login_record", { p_account: account, p_ok: true });
  return json({ session: data.session });
});
