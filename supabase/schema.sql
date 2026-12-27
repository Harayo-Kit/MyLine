-- MyLine — Supabase schema
-- Run this once in the Supabase SQL editor (or via the Management API)
-- after creating the project. Safe to re-run.

create extension if not exists pgcrypto;

-- ---------- Tables ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text not null default '',
  factory text default '',
  phone text default '',
  role text not null default 'user' check (role in ('admin','user')),
  created_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  is_group boolean not null default false,
  title text default '',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists messages_conv_idx
  on public.messages (conversation_id, created_at);

-- Profile location fields (added for nearby people; safe to re-run).
-- lat/lng are stored rounded to ~2 decimals by the app (~1 km precision).
alter table public.profiles add column if not exists area text default '';
alter table public.profiles add column if not exists lat numeric;
alter table public.profiles add column if not exists lng numeric;
alter table public.profiles add column if not exists share_location boolean not null default false;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  poster_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  company text default '',
  area text default '',
  salary text default '',
  phone text default '',
  description text default '' check (char_length(description) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists jobs_created_idx on public.jobs (created_at desc);

create table if not exists public.friendships (
  requester_id uuid not null references public.profiles(id) on delete cascade,
  addressee_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);
-- Prevent a duplicate pair in the reverse direction.
alter table public.profiles add column if not exists gender text default ''
  check (gender in ('','female','male'));
alter table public.profiles add column if not exists age int
  check (age is null or (age >= 18 and age <= 100));
alter table public.profiles add column if not exists bio text default ''
  check (char_length(bio) <= 300);
alter table public.profiles add column if not exists photo_url text default '';
alter table public.profiles add column if not exists looking_for text not null default 'friends'
  check (looking_for in ('friends','partner','both'));

create table if not exists public.likes (
  liker_id uuid not null references public.profiles(id) on delete cascade,
  liked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (liker_id, liked_id),
  check (liker_id <> liked_id)
);

create table if not exists public.blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_id uuid not null references public.profiles(id) on delete cascade,
  reason text default '' check (char_length(reason) <= 1000),
  created_at timestamptz not null default now()
);

create unique index if not exists friendships_pair_idx
  on public.friendships (least(requester_id, addressee_id),
                         greatest(requester_id, addressee_id));


-- ---------- Auto-create a profile for every new auth user ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, phone, age)
  values (
    new.id,
    new.email,
    -- Never store a phone number / email prefix as the display name.
    case
      when coalesce(new.raw_user_meta_data->>'display_name', '')
             ~ '^\+?[0-9 ()-]+$'
        then ''
      else coalesce(new.raw_user_meta_data->>'display_name', '')
    end,
    coalesce(new.raw_user_meta_data->>'phone', ''),
    nullif(new.raw_user_meta_data->>'age', '')::int
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Helper: is the current user a member of a conversation? ----------
create or replace function public.is_member(conv uuid)
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from public.conversation_members
    where conversation_id = conv and user_id = auth.uid()
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.jobs enable row level security;
alter table public.friendships enable row level security;
alter table public.likes enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;

-- Profiles: everyone signed in can read; users edit only their own row
-- (role changes are admin-only, enforced by the trigger below).
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles
  for select to authenticated using (true);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- Prevent non-admins from promoting themselves.
create or replace function public.guard_role_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only admins can change roles';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_role on public.profiles;
create trigger profiles_guard_role
  before update on public.profiles
  for each row execute function public.guard_role_change();

-- Conversations: members can read; any signed-in user can create.
drop policy if exists conversations_read on public.conversations;
create policy conversations_read on public.conversations
  for select to authenticated using (public.is_member(id) or created_by = auth.uid());

drop policy if exists conversations_insert on public.conversations;
create policy conversations_insert on public.conversations
  for insert to authenticated with check (created_by = auth.uid());

drop policy if exists conversations_update on public.conversations;
create policy conversations_update on public.conversations
  for update to authenticated using (public.is_member(id));

-- Members: members can see the member list; creator flow inserts rows.
-- A user may add members to a conversation they belong to, or add
-- themselves to a conversation they just created.
drop policy if exists members_read on public.conversation_members;
create policy members_read on public.conversation_members
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists members_insert on public.conversation_members;
create policy members_insert on public.conversation_members
  for insert to authenticated
  with check (
    public.is_member(conversation_id)
    or exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.created_by = auth.uid()
    )
  );

drop policy if exists members_delete on public.conversation_members;
create policy members_delete on public.conversation_members
  for delete to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Messages: only conversation members can read or send.
drop policy if exists messages_read on public.messages;
create policy messages_read on public.messages
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages
  for insert to authenticated
  with check (sender_id = auth.uid() and public.is_member(conversation_id));

-- Jobs: signed-in users read all; anyone posts as themselves;
-- poster or admin deletes.
drop policy if exists jobs_read on public.jobs;
create policy jobs_read on public.jobs
  for select to authenticated using (true);

drop policy if exists jobs_insert on public.jobs;
create policy jobs_insert on public.jobs
  for insert to authenticated with check (poster_id = auth.uid());

drop policy if exists jobs_delete on public.jobs;
create policy jobs_delete on public.jobs
  for delete to authenticated
  using (poster_id = auth.uid() or public.is_admin());

-- Friendships: only the two parties can read; the requester sends,
-- the addressee accepts (updates status), either side can delete
-- (decline / unfriend / cancel).
drop policy if exists friendships_read on public.friendships;
create policy friendships_read on public.friendships
  for select to authenticated
  using (requester_id = auth.uid() or addressee_id = auth.uid());

drop policy if exists friendships_insert on public.friendships;
create policy friendships_insert on public.friendships
  for insert to authenticated with check (requester_id = auth.uid());

drop policy if exists friendships_update on public.friendships;
create policy friendships_update on public.friendships
  for update to authenticated
  using (addressee_id = auth.uid())
  with check (addressee_id = auth.uid());

drop policy if exists friendships_delete on public.friendships;
create policy friendships_delete on public.friendships
  for delete to authenticated
  using (requester_id = auth.uid() or addressee_id = auth.uid());

-- Likes: only the two parties read; liker sends/removes own like.
drop policy if exists likes_read on public.likes;
create policy likes_read on public.likes
  for select to authenticated
  using (liker_id = auth.uid() or liked_id = auth.uid());
drop policy if exists likes_insert on public.likes;
create policy likes_insert on public.likes
  for insert to authenticated with check (liker_id = auth.uid());
drop policy if exists likes_delete on public.likes;
create policy likes_delete on public.likes
  for delete to authenticated using (liker_id = auth.uid());

-- Blocks: blocker manages own block list.
drop policy if exists blocks_read on public.blocks;
create policy blocks_read on public.blocks
  for select to authenticated using (blocker_id = auth.uid());
drop policy if exists blocks_insert on public.blocks;
create policy blocks_insert on public.blocks
  for insert to authenticated with check (blocker_id = auth.uid());
drop policy if exists blocks_delete on public.blocks;
create policy blocks_delete on public.blocks
  for delete to authenticated using (blocker_id = auth.uid());

-- Reports: anyone signed in can report; only admins read reports.
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports
  for insert to authenticated with check (reporter_id = auth.uid());
drop policy if exists reports_read_admin on public.reports;
create policy reports_read_admin on public.reports
  for select to authenticated using (public.is_admin());

-- ---------- Grants (RLS policies need table privileges too) ----------
grant select, insert, update, delete
  on public.profiles, public.conversations, public.conversation_members,
     public.messages, public.jobs, public.friendships,
     public.likes, public.blocks, public.reports
  to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------- Realtime ----------
-- Add messages to the realtime publication (ignore error if already added).
do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
end $$;

-- Make the first admin manually after sign-up, e.g.:
-- update public.profiles set role = 'admin' where email = 'you@example.com';

-- ---------- Profile photos: public-read `avatars` bucket ----------
-- (same as supabase/storage.sql; each user uploads to avatars/<auth.uid()>/…)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars', 'avatars', true, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif',
        'image/heic', 'image/heif']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists avatars_public_read on storage.objects;
create policy avatars_public_read on storage.objects
  for select to public
  using (bucket_id = 'avatars');

drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ---------- Chat upgrade: attachments, unsend, pin, seen, nickname, reactions ----------
alter table public.messages add column if not exists kind text not null default 'text'
  check (kind in ('text','image','video','file'));
alter table public.messages add column if not exists attachment_url text;
alter table public.messages add column if not exists attachment_name text;
alter table public.messages add column if not exists attachment_size bigint;
alter table public.messages add column if not exists unsent_at timestamptz;
alter table public.messages add column if not exists pinned boolean not null default false;

-- nickname: name I gave this chat/person (only I see it, stored on my row).
-- last_read_at: when I last opened the chat (seen receipts for the sender).
alter table public.conversation_members add column if not exists nickname text default '';
alter table public.conversation_members add column if not exists last_read_at timestamptz;

create table if not exists public.message_reactions (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  reaction text not null check (char_length(reaction) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
alter table public.message_reactions enable row level security;

-- Members may update messages (pin by any member; unsend/body only sender,
-- enforced by trigger below).
drop policy if exists messages_update on public.messages;
create policy messages_update on public.messages
  for update to authenticated
  using (public.is_member(conversation_id))
  with check (public.is_member(conversation_id));

create or replace function public.guard_message_update()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if (new.body is distinct from old.body
      or new.unsent_at is distinct from old.unsent_at
      or new.attachment_url is distinct from old.attachment_url)
     and old.sender_id <> auth.uid() and not public.is_admin() then
    raise exception 'Only the sender can unsend or edit a message';
  end if;
  if new.sender_id is distinct from old.sender_id
     or new.conversation_id is distinct from old.conversation_id then
    raise exception 'Message owner/conversation cannot change';
  end if;
  return new;
end;
$$;
drop trigger if exists messages_guard_update on public.messages;
create trigger messages_guard_update
  before update on public.messages
  for each row execute function public.guard_message_update();

-- Members update only their own member row (nickname / last_read_at).
drop policy if exists members_update_own on public.conversation_members;
create policy members_update_own on public.conversation_members
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Reactions: conversation members read; users manage only their own.
drop policy if exists reactions_read on public.message_reactions;
create policy reactions_read on public.message_reactions
  for select to authenticated
  using (exists (select 1 from public.messages m
                 where m.id = message_id and public.is_member(m.conversation_id)));
drop policy if exists reactions_insert on public.message_reactions;
create policy reactions_insert on public.message_reactions
  for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.messages m
    where m.id = message_id and public.is_member(m.conversation_id)));
drop policy if exists reactions_update on public.message_reactions;
create policy reactions_update on public.message_reactions
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists reactions_delete on public.message_reactions;
create policy reactions_delete on public.message_reactions
  for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.message_reactions to authenticated;

-- Realtime for reactions + member updates (seen/nickname) + message updates.
do $$
begin
  alter publication supabase_realtime add table public.message_reactions;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.conversation_members;
exception when duplicate_object then null;
end $$;
alter table public.messages replica identity full;
alter table public.conversation_members replica identity full;

-- ---------- Chat attachments: public-read `chat-files` bucket (25 MB) ----------
-- Each user uploads to chat-files/<auth.uid()>/…; links are public URLs
-- (same model as avatars), so do not share sensitive files.
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-files', 'chat-files', true, 26214400)
on conflict (id) do update set public = true, file_size_limit = 26214400;

drop policy if exists chat_files_public_read on storage.objects;
create policy chat_files_public_read on storage.objects
  for select to public using (bucket_id = 'chat-files');
drop policy if exists chat_files_insert_own on storage.objects;
create policy chat_files_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'chat-files'
    and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists chat_files_update_own on storage.objects;
create policy chat_files_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'chat-files'
    and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'chat-files'
    and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists chat_files_delete_own on storage.objects;
create policy chat_files_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'chat-files'
    and (storage.foldername(name))[1] = auth.uid()::text);

-- Profile gallery: up to 10 photo URLs (avatars bucket), main = photo_url.
alter table public.profiles add column if not exists photos jsonb not null default '[]'::jsonb;
alter table public.profiles drop constraint if exists profiles_photos_max10;
alter table public.profiles add constraint profiles_photos_max10
  check (jsonb_typeof(photos) = 'array' and jsonb_array_length(photos) <= 10);

-- Chat-list actions: delete-for-me + restrict (see chat-upgrade.sql).
alter table public.conversation_members add column if not exists hidden_at timestamptz;
alter table public.conversation_members add column if not exists restricted boolean not null default false;
