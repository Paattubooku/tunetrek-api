-- Listening signals for recommendations. Additive: no existing table changes.
-- One row per (user, song): counters plus two exponentially decaying affinity scores,
-- so taste is tracked without storing an ever-growing event log.
create table public.song_stats (
  user_id uuid not null references auth.users on delete cascade,
  song_id text not null,
  item jsonb not null,
  plays int not null default 0,
  completes int not null default 0,
  skips int not null default 0,
  ms_played bigint not null default 0,
  short_score real not null default 0, -- half-life 14 days
  long_score real not null default 0,  -- half-life 120 days
  first_played_at timestamptz not null default now(),
  last_event_at timestamptz not null default now(),
  primary key (user_id, song_id)
);
create index song_stats_user_last_idx on public.song_stats (user_id, last_event_at desc);

-- "Not for me": songs or artists the user never wants recommended.
create table public.not_interested (
  user_id uuid not null references auth.users on delete cascade,
  item_type text not null check (item_type in ('song', 'artist')),
  item_id text not null,
  name text,
  created_at timestamptz not null default now(),
  primary key (user_id, item_type, item_id)
);

alter table public.song_stats enable row level security;
alter table public.not_interested enable row level security;
create policy song_stats_own on public.song_stats for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy not_interested_own on public.not_interested for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Record one listening event for the signed-in user. Weights: complete +1, play (30 s+) +0.5,
-- early skip -0.6. Scores decay before the new weight is added.
create or replace function public.record_listen(p_song_id text, p_item jsonb, p_event text, p_ms int)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  w real;
begin
  if uid is null then raise exception 'not signed in'; end if;
  w := case p_event when 'complete' then 1.0 when 'play' then 0.5 when 'skip' then -0.6 end;
  if w is null then raise exception 'unknown event %', p_event; end if;
  insert into public.song_stats as s
    (user_id, song_id, item, plays, completes, skips, ms_played, short_score, long_score)
  values (uid, p_song_id, p_item, (p_event <> 'skip')::int, (p_event = 'complete')::int,
          (p_event = 'skip')::int, greatest(coalesce(p_ms, 0), 0), w, w)
  on conflict (user_id, song_id) do update set
    item = excluded.item,
    plays = s.plays + excluded.plays,
    completes = s.completes + excluded.completes,
    skips = s.skips + excluded.skips,
    ms_played = s.ms_played + excluded.ms_played,
    short_score = s.short_score * power(0.5, extract(epoch from now() - s.last_event_at) / (14 * 86400)) + w,
    long_score = s.long_score * power(0.5, extract(epoch from now() - s.last_event_at) / (120 * 86400)) + w,
    last_event_at = now();
  -- Occasionally drop rows that no longer say anything about taste.
  if random() < 0.02 then
    delete from public.song_stats
    where user_id = uid and last_event_at < now() - interval '365 days' and abs(long_score) < 0.1;
  end if;
end $$;
revoke all on function public.record_listen(text, jsonb, text, int) from public, anon;
grant execute on function public.record_listen(text, jsonb, text, int) to authenticated;
