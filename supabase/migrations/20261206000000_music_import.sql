-- Importing a library from another service (Apple Music, via an iPhone Shortcut). Additive only.
--
-- import_codes: one secret code per user, stored as a SHA-256 hash. The Shortcut has no login, so
--   it sends this code instead; it can only upload import lists, nothing else.
-- import_jobs: one uploaded list (library, favourites or a playlist). The signed-in app works
--   through it a few songs at a time, matching each to a TuneTrek song and saving it.

create table public.import_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.import_codes enable row level security;
create policy import_codes_own_select on public.import_codes for select to authenticated using ((select auth.uid()) = user_id);
create policy import_codes_own_insert on public.import_codes for insert to authenticated with check ((select auth.uid()) = user_id);
create policy import_codes_own_update on public.import_codes for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy import_codes_own_delete on public.import_codes for delete to authenticated using ((select auth.uid()) = user_id);

create table public.import_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null default 'apple-music',
  kind text not null check (kind in ('library', 'favourites', 'playlist')),
  name text not null check (char_length(name) between 1 and 100),
  songs jsonb not null check (jsonb_typeof(songs) = 'array'),
  total int not null check (total between 0 and 10000),
  progress int not null default 0,
  matched int not null default 0,
  unmatched jsonb not null default '[]'::jsonb,
  playlist_id uuid references public.user_playlists (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'running', 'done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index import_jobs_user_idx on public.import_jobs (user_id, created_at);
alter table public.import_jobs enable row level security;
-- Owners read, update (progress) and delete their jobs. Rows are only created by import_upload.
create policy import_jobs_own_select on public.import_jobs for select to authenticated using ((select auth.uid()) = user_id);
create policy import_jobs_own_update on public.import_jobs for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy import_jobs_own_delete on public.import_jobs for delete to authenticated using ((select auth.uid()) = user_id);

-- Upload from the Shortcut: the API hashes the code it was sent and calls this. Returns the new
-- job id, or raises 'invalid_code'. Keeps at most 50 jobs per user (oldest finished ones go).
create or replace function public.import_upload(p_code_hash text, p_kind text, p_name text, p_songs jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid;
  jid uuid;
begin
  select user_id into uid from public.import_codes where code_hash = p_code_hash;
  if uid is null then
    raise exception 'invalid_code' using errcode = '28000';
  end if;
  update public.import_codes set last_used_at = now() where user_id = uid;
  insert into public.import_jobs (user_id, kind, name, songs, total)
  values (uid, p_kind, p_name, p_songs, jsonb_array_length(p_songs))
  returning id into jid;
  delete from public.import_jobs
  where user_id = uid and status = 'done'
    and id not in (select id from public.import_jobs where user_id = uid order by created_at desc limit 50);
  return jid;
end $$;

revoke all on function public.import_upload(text, text, text, jsonb) from public;
grant execute on function public.import_upload(text, text, text, jsonb) to anon, authenticated;
