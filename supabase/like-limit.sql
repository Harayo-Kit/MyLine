-- MyLine daily like limit: 10 likes per rolling 24 hours.
-- Ledger table prevents unlike/re-like refund loophole.
create table if not exists public.like_events (
  id bigint generated always as identity primary key,
  liker_id uuid not null references public.profiles(id) on delete cascade,
  liked_id uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists like_events_liker_time
  on public.like_events (liker_id, created_at desc);
alter table public.like_events enable row level security;
-- No direct client access; only trigger/RPC (security definer) touch it.
revoke all on public.like_events from authenticated, anon;

-- Backfill once from existing likes (only if ledger empty for that pair/time).
insert into public.like_events (liker_id, liked_id, created_at)
select l.liker_id, l.liked_id, l.created_at from public.likes l
where not exists (select 1 from public.like_events e
  where e.liker_id = l.liker_id and e.liked_id = l.liked_id
    and e.created_at = l.created_at);

create or replace function public.enforce_daily_like_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare used int; oldest timestamptz;
begin
  -- Admin/owner: unlimited likes, exempt from limit and ledger.
  if exists (select 1 from public.profiles where id = new.liker_id and role = 'admin') then
    return new;
  end if;
  -- Serialize per liker to avoid race past the limit.
  perform pg_advisory_xact_lock(hashtext('like-limit:' || new.liker_id::text));
  select count(*), min(created_at) into used, oldest
  from public.like_events
  where liker_id = new.liker_id and created_at > now() - interval '24 hours';
  if used >= 10 then
    raise exception 'LIKE_LIMIT_10: daily like limit reached, retry after %',
      (oldest + interval '24 hours') using errcode = 'P0001';
  end if;
  insert into public.like_events (liker_id, liked_id) values (new.liker_id, new.liked_id);
  return new;
end $$;

drop trigger if exists likes_daily_limit on public.likes;
create trigger likes_daily_limit
  before insert on public.likes
  for each row execute function public.enforce_daily_like_limit();

create or replace function public.my_like_status()
returns json language plpgsql security definer set search_path = public as $$
declare used int; oldest timestamptz;
begin
  if exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    return json_build_object('unlimited', true, 'used', 0, 'remaining', null, 'reset_at', null);
  end if;
  select count(*), min(created_at) into used, oldest
  from public.like_events
  where liker_id = auth.uid() and created_at > now() - interval '24 hours';
  return json_build_object(
    'unlimited', false,
    'used', least(10, used),
    'remaining', greatest(0, 10 - used),
    'reset_at', case when used >= 10 then oldest + interval '24 hours' end);
end $$;
revoke all on function public.my_like_status() from public, anon;
grant execute on function public.my_like_status() to authenticated;
