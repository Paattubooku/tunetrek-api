-- Failed-login guard for the username-login edge function. Additive: new private table + two
-- functions only the service role (the edge function) may call. Caps guessing at 10 failures per
-- account per 15 minutes, however the function is reached (through the API or directly).
create table private.login_failures (
  account text not null,
  failed_at timestamptz not null default now()
);
create index login_failures_account_idx on private.login_failures (account, failed_at desc);
alter table private.login_failures enable row level security;

create or replace function public.login_blocked(p_account text) returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) >= 10 from private.login_failures
  where account = lower(p_account) and failed_at > now() - interval '15 minutes'
$$;

create or replace function public.login_record(p_account text, p_ok boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ok then
    delete from private.login_failures where account = lower(p_account);
  else
    insert into private.login_failures (account) values (lower(p_account));
  end if;
  -- keep the table tiny
  delete from private.login_failures where failed_at < now() - interval '1 day';
end $$;

revoke all on function public.login_blocked(text) from public, anon, authenticated;
revoke all on function public.login_record(text, boolean) from public, anon, authenticated;
grant execute on function public.login_blocked(text) to service_role;
grant execute on function public.login_record(text, boolean) to service_role;
