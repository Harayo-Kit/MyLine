-- MyLine likes: UNLIMITED for everyone (daily limit removed 2026-12-27).
-- like_events ledger kept harmless (history only, no enforcement).
create table if not exists public.like_events (
  id bigint generated always as identity primary key,
  liker_id uuid not null references public.profiles(id) on delete cascade,
  liked_id uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists like_events_liker_time
  on public.like_events (liker_id, created_at desc);
alter table public.like_events enable row level security;
revoke all on public.like_events from authenticated, anon;

-- Disable enforcement: trigger function is now a no-op that only
-- records the event in the ledger; it never raises / blocks a like.
create or replace function public.enforce_daily_like_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.like_events (liker_id, liked_id) values (new.liker_id, new.liked_id);
  return new;
exception when others then
  return new; -- ledger must never block a like
end $$;

drop trigger if exists likes_daily_limit on public.likes;
create trigger likes_daily_limit
  before insert on public.likes
  for each row execute function public.enforce_daily_like_limit();

-- Everyone is unlimited.
create or replace function public.my_like_status()
returns json language plpgsql security definer set search_path = public as $$
begin
  return json_build_object('unlimited', true, 'used', 0, 'remaining', null, 'reset_at', null);
end $$;
revoke all on function public.my_like_status() from public, anon;
grant execute on function public.my_like_status() to authenticated;
