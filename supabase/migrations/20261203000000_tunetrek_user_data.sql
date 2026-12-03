-- Applied to project fpipmxootfvcghcmemag (tunetrek, ap-south-1, free tier).
create extension if not exists citext with schema extensions;

create table public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  username extensions.citext not null unique check (username ~ '^[A-Za-z0-9_.]{3,30}$'),
  created_at timestamptz not null default now()
);
create table public.favorites (
  user_id uuid not null references auth.users on delete cascade,
  item_id text not null,
  item_type text not null check (item_type in ('song','album','playlist','artist')),
  item jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, item_type, item_id)
);
create table public.recently_played (
  user_id uuid not null references auth.users on delete cascade,
  song_id text not null,
  item jsonb not null,
  played_at timestamptz not null default now(),
  primary key (user_id, song_id)
);
create index recently_played_user_played_idx on public.recently_played (user_id, played_at desc);
create table public.user_playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  created_at timestamptz not null default now()
);
create index user_playlists_user_idx on public.user_playlists (user_id);
create table public.user_playlist_items (
  playlist_id uuid not null references public.user_playlists on delete cascade,
  song_id text not null,
  item jsonb not null,
  position int not null,
  primary key (playlist_id, song_id)
);
create table public.preferences (
  user_id uuid primary key references auth.users on delete cascade,
  languages text[] not null default '{}',
  city text,
  state text,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.favorites enable row level security;
alter table public.recently_played enable row level security;
alter table public.user_playlists enable row level security;
alter table public.user_playlist_items enable row level security;
alter table public.preferences enable row level security;

create policy profiles_own on public.profiles for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy favorites_own on public.favorites for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy recent_own on public.recently_played for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy playlists_own on public.user_playlists for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy playlist_items_own on public.user_playlist_items for all to authenticated
  using (exists (select 1 from public.user_playlists p where p.id = playlist_id and p.user_id = (select auth.uid())))
  with check (exists (select 1 from public.user_playlists p where p.id = playlist_id and p.user_id = (select auth.uid())));
create policy preferences_own on public.preferences for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create or replace function public.ping() returns int language sql security invoker set search_path = '' as $$ select 1 $$;
grant execute on function public.ping() to anon, authenticated;
