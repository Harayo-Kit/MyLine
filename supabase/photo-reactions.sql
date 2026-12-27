-- MyLine photo reactions: others react to profile/gallery photos.
-- Run once on the MyLine Supabase project (re-runnable).
-- One reaction per person per photo; counts are readable by any
-- signed-in user, only the reactor can add/change/remove their own.

create table if not exists public.photo_reactions (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  photo_url text not null check (char_length(photo_url) between 1 and 2000),
  reactor_id uuid not null references public.profiles(id) on delete cascade,
  reaction text not null check (reaction in ('❤️','👍','😂','😮','😢','🙏')),
  created_at timestamptz not null default now(),
  primary key (owner_id, photo_url, reactor_id),
  check (owner_id <> reactor_id)
);

create index if not exists photo_reactions_owner_idx
  on public.photo_reactions (owner_id);
create index if not exists photo_reactions_reactor_idx
  on public.photo_reactions (reactor_id);

alter table public.photo_reactions enable row level security;

drop policy if exists photo_reactions_read on public.photo_reactions;
create policy photo_reactions_read on public.photo_reactions
  for select to authenticated using (true);

drop policy if exists photo_reactions_insert on public.photo_reactions;
create policy photo_reactions_insert on public.photo_reactions
  for insert to authenticated
  with check (reactor_id = auth.uid() and owner_id <> auth.uid());

drop policy if exists photo_reactions_update on public.photo_reactions;
create policy photo_reactions_update on public.photo_reactions
  for update to authenticated
  using (reactor_id = auth.uid())
  with check (reactor_id = auth.uid() and owner_id <> auth.uid());

drop policy if exists photo_reactions_delete on public.photo_reactions;
create policy photo_reactions_delete on public.photo_reactions
  for delete to authenticated using (reactor_id = auth.uid());

grant select, insert, update, delete on public.photo_reactions to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.photo_reactions;
exception when duplicate_object then null;
end $$;
alter table public.photo_reactions replica identity full;
