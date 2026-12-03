-- Create the profile (unique username) at sign-up from user metadata, so username login works
-- right after e-mail confirmation. A taken or invalid username makes sign-up fail (no orphan user).
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u text := nullif(trim(new.raw_user_meta_data ->> 'username'), '');
begin
  if u is not null then
    insert into public.profiles (user_id, username) values (new.id, u);
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Boolean-only availability check for the sign-up form (no profile data is exposed).
create or replace function public.username_available(p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_username ~ '^[A-Za-z0-9_.]{3,30}$'
     and not exists (select 1 from public.profiles where username = p_username::extensions.citext)
$$;
revoke all on function public.username_available(text) from public;
grant execute on function public.username_available(text) to anon, authenticated;
