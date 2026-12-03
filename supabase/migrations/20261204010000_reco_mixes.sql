-- Generated mixes, stored per period so Daily Mixes stay stable for the day and
-- Discover Weekly for the week. Rebuilt when the period changes. Additive.
create table public.reco_mixes (
  user_id uuid not null references auth.users on delete cascade,
  mix_id text not null,
  period text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, mix_id)
);
alter table public.reco_mixes enable row level security;
create policy reco_mixes_own on public.reco_mixes for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
