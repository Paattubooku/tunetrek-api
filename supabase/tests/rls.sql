-- Cross-user isolation test. CI runs it against a fresh database built from supabase/migrations.
-- Two users each own one row in every user table; then, acting as user A through the same roles
-- the API uses (authenticated + JWT claims), A must see and change only A's rows, and the anon
-- role must see nothing. Any failed check raises and stops the run (psql -v ON_ERROR_STOP=1).
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'a@test.local', 'authenticated', 'authenticated', '{"username":"user_a"}'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test.local', 'authenticated', 'authenticated', '{"username":"user_b"}');

do $$
declare u uuid;
begin
  foreach u in array array['00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b']::uuid[] loop
    insert into public.favorites (user_id, item_id, item_type, item) values (u, 'song1', 'song', '{}');
    insert into public.recently_played (user_id, song_id, item) values (u, 'song1', '{}');
    insert into public.user_playlists (id, user_id, name) values (u, u, 'mine');
    insert into public.user_playlist_items (playlist_id, song_id, item, position) values (u, 'song1', '{}', 0);
    insert into public.preferences (user_id, languages) values (u, '{tamil}');
    insert into public.song_stats (user_id, song_id, item) values (u, 'song1', '{}');
    insert into public.not_interested (user_id, item_type, item_id) values (u, 'song', 'song9');
    insert into public.reco_mixes (user_id, mix_id, period, payload) values (u, 'daily-1', '2026-12-05', '{}');
    insert into public.import_codes (user_id, code_hash) values (u, 'hash-' || u::text);
    perform public.import_upload('hash-' || u::text, 'favourites', 'Favourite Songs', '[{"title":"t","artist":"a","album":"","durationSec":null}]');
  end loop;
end $$;

-- The sign-up trigger made both profiles.
do $$ begin
  if (select count(*) from public.profiles) <> 2 then raise exception 'sign-up trigger did not create profiles'; end if;
end $$;

-- ---- act as user A ----
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);

do $$
declare
  t text;
  n int;
  b uuid := '00000000-0000-0000-0000-00000000000b';
begin
  foreach t in array array['profiles', 'favorites', 'recently_played', 'user_playlists', 'preferences', 'song_stats', 'not_interested', 'reco_mixes', 'import_codes', 'import_jobs'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 1 then raise exception 'A sees % rows in % (expected only their own 1)', n, t; end if;
    execute format('select count(*) from public.%I where user_id = $1', t) using b into n;
    if n <> 0 then raise exception 'A can read B''s rows in %', t; end if;
  end loop;
  select count(*) into n from public.user_playlist_items;
  if n <> 1 then raise exception 'A sees % playlist items (expected 1)', n; end if;

  -- A cannot change or delete B's rows (RLS hides them, so 0 rows are touched).
  update public.user_playlists set name = 'hacked' where user_id = b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A updated B''s playlist'; end if;
  delete from public.favorites where user_id = b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A deleted B''s favourites'; end if;

  -- A cannot write a row that claims to be B's.
  begin
    insert into public.favorites (user_id, item_id, item_type, item) values (b, 'x', 'song', '{}');
    raise exception 'A inserted a row owned by B';
  exception when insufficient_privilege then null;
  end;
  -- ...nor add songs to B's playlist.
  begin
    insert into public.user_playlist_items (playlist_id, song_id, item, position) values (b, 'x', '{}', 1);
    raise exception 'A added a song to B''s playlist';
  exception when insufficient_privilege then null;
  end;

  -- Import jobs are only created through import_upload, never inserted directly...
  begin
    insert into public.import_jobs (user_id, kind, name, songs, total) values ((select auth.uid()), 'playlist', 'x', '[]', 0);
    raise exception 'A inserted an import job directly';
  exception when insufficient_privilege then null;
  end;
  -- ...and an unknown code is refused.
  begin
    perform public.import_upload('not-a-real-hash', 'playlist', 'x', '[]');
    raise exception 'import_upload accepted an unknown code';
  exception when sqlstate '28000' then null;
  end;

  -- The failed-login guard is only for the service role.
  begin
    perform public.login_blocked('a@test.local');
    raise exception 'authenticated can call login_blocked';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---- act as an anonymous visitor ----
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare t text; n int;
begin
  foreach t in array array['favorites', 'recently_played', 'user_playlists', 'user_playlist_items', 'preferences', 'song_stats', 'not_interested', 'reco_mixes', 'import_codes', 'import_jobs'] loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      if n <> 0 then raise exception 'anon sees % rows in %', n, t; end if;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;

-- ---- the failed-login guard itself (as the service role) ----
reset role;
set local role service_role;
do $$
declare i int;
begin
  for i in 1..9 loop perform public.login_record('Victim@Test.local', false); end loop;
  if public.login_blocked('victim@test.local') then raise exception 'blocked after only 9 failures'; end if;
  perform public.login_record('victim@test.local', false);
  if not public.login_blocked('VICTIM@test.local') then raise exception 'not blocked after 10 failures'; end if;
  perform public.login_record('victim@test.local', true);
  if public.login_blocked('victim@test.local') then raise exception 'a successful login did not clear the count'; end if;
end $$;

rollback;
\echo 'RLS isolation and login guard: all checks passed'
