-- With search_path = '' the citext "=" operator is not resolved, so compare lower-cased text.
create or replace function public.username_available(p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_username ~ '^[A-Za-z0-9_.]{3,30}$'
     and not exists (select 1 from public.profiles where lower(username::text) = lower(p_username))
$$;
