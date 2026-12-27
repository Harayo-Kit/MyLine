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

-- MyLine — features upgrade: usernames/privacy/ban, replies/edits/expiring
-- messages, disappearing chats, calls, stories, channels, admin read access.
--
-- Run this ONCE in the Supabase SQL editor (or via the Management API),
-- after supabase/schema.sql and supabase/chat-upgrade.sql have been applied
-- (it relies on public.is_admin(), public.is_member(uuid), and the existing
-- profiles / conversations / conversation_members / messages / reports
-- tables and their guard triggers).
--
-- Fully re-runnable / idempotent: every statement uses IF NOT EXISTS,
-- DROP ... IF EXISTS before CREATE, CREATE OR REPLACE, or a guarded DO
-- block, so running it again is a no-op rather than an error.

create extension if not exists pgcrypto;

-- ---------- Profiles: username, presence, privacy, notifications, ban ----------
-- username is optional (NULL = not chosen yet); when set it must be
-- 3–20 chars of lowercase letters, digits or underscore, and unique
-- (enforced by the unique index below; NULLs never clash).
alter table public.profiles add column if not exists username text;
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles add constraint profiles_username_format
  check (username is null or username ~ '^[a-z0-9_]{3,20}$');

alter table public.profiles add column if not exists last_seen_at timestamptz;
alter table public.profiles add column if not exists hide_last_seen boolean not null default false;
alter table public.profiles add column if not exists hide_online boolean not null default false;
alter table public.profiles add column if not exists read_receipts_off boolean not null default false;
alter table public.profiles add column if not exists notif_sound boolean not null default true;
alter table public.profiles add column if not exists banned boolean not null default false;

-- Extend the existing guard (trigger profiles_guard_role already points at
-- this function): role AND banned may only be changed by an admin, so a
-- user cannot un-ban themselves via profiles_update_own.
create or replace function public.guard_role_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only admins can change roles';
  end if;
  if new.banned is distinct from old.banned and not public.is_admin() then
    raise exception 'Only admins can change banned status';
  end if;
  return new;
end;
$$;

-- ---------- Messages: replies, edits, expiry, more kinds ----------
alter table public.messages add column if not exists kind text not null default 'text';
alter table public.messages add column if not exists reply_to_id uuid
  references public.messages(id) on delete set null;
alter table public.messages add column if not exists edited_at timestamptz;
alter table public.messages add column if not exists expires_at timestamptz;

-- Widen the kind check. The original was an inline column check, so its
-- auto-generated name is messages_kind_check; drop/recreate it by name.
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check
  check (kind in ('text','image','video','file',
                  'audio','sticker','location','contact','system'));

-- ---------- Conversations: disappearing messages ----------
-- NULL = off; otherwise one of 1 hour / 1 day / 1 week, in seconds.
-- The app stamps messages.expires_at = created_at + disappearing_seconds.
alter table public.conversations add column if not exists disappearing_seconds int;
alter table public.conversations drop constraint if exists conversations_disappearing_seconds_check;
alter table public.conversations add constraint conversations_disappearing_seconds_check
  check (disappearing_seconds is null
         or disappearing_seconds in (3600, 86400, 604800));

-- ---------- Calls (signalling/history rows; media is peer-to-peer) ----------
create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  caller_id uuid not null references public.profiles(id) on delete cascade,
  callee_id uuid not null references public.profiles(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  video boolean not null default false,
  status text not null default 'ringing'
    check (status in ('ringing','answered','missed','ended','declined')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  duration_seconds int not null default 0 check (duration_seconds >= 0),
  created_at timestamptz not null default now(),
  check (caller_id <> callee_id)
);
alter table public.calls enable row level security;

-- Parties read/update their own calls (callee answers/declines, either
-- side ends); only the caller creates the row; admins read all.
drop policy if exists calls_read on public.calls;
create policy calls_read on public.calls
  for select to authenticated
  using (caller_id = auth.uid() or callee_id = auth.uid() or public.is_admin());
drop policy if exists calls_insert on public.calls;
create policy calls_insert on public.calls
  for insert to authenticated with check (caller_id = auth.uid());
drop policy if exists calls_update on public.calls;
create policy calls_update on public.calls
  for update to authenticated
  using (caller_id = auth.uid() or callee_id = auth.uid())
  with check (caller_id = auth.uid() or callee_id = auth.uid());

-- ---------- Stories (24-hour photos) ----------
create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  photo_url text not null check (char_length(photo_url) between 1 and 2000),
  caption text not null default '' check (char_length(caption) <= 500),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
alter table public.stories enable row level security;

-- Signed-in users read unexpired stories (own ones even after expiry,
-- admins for moderation); post as yourself; delete own (or admin).
drop policy if exists stories_read on public.stories;
create policy stories_read on public.stories
  for select to authenticated
  using (expires_at > now() or user_id = auth.uid() or public.is_admin());
drop policy if exists stories_insert on public.stories;
create policy stories_insert on public.stories
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists stories_delete on public.stories;
create policy stories_delete on public.stories
  for delete to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- ---------- Channels (broadcast: owner posts, everyone follows) ----------
create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  created_at timestamptz not null default now()
);

create table if not exists public.channel_posts (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create table if not exists public.channel_followers (
  channel_id uuid not null references public.channels(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (channel_id, user_id)
);

alter table public.channels enable row level security;
alter table public.channel_posts enable row level security;
alter table public.channel_followers enable row level security;

-- Channels: everyone signed in reads; create as yourself;
-- owner (or admin) edits/deletes.
drop policy if exists channels_read on public.channels;
create policy channels_read on public.channels
  for select to authenticated using (true);
drop policy if exists channels_insert on public.channels;
create policy channels_insert on public.channels
  for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists channels_update on public.channels;
create policy channels_update on public.channels
  for update to authenticated
  using (owner_id = auth.uid() or public.is_admin())
  with check (owner_id = auth.uid() or public.is_admin());
drop policy if exists channels_delete on public.channels;
create policy channels_delete on public.channels
  for delete to authenticated
  using (owner_id = auth.uid() or public.is_admin());

-- Posts: everyone reads; only the channel owner may post (as themselves);
-- author (or admin) deletes.
drop policy if exists channel_posts_read on public.channel_posts;
create policy channel_posts_read on public.channel_posts
  for select to authenticated using (true);
drop policy if exists channel_posts_insert on public.channel_posts;
create policy channel_posts_insert on public.channel_posts
  for insert to authenticated
  with check (
    author_id = auth.uid()
    and exists (
      select 1 from public.channels c
      where c.id = channel_id and c.owner_id = auth.uid()
    )
  );
drop policy if exists channel_posts_delete on public.channel_posts;
create policy channel_posts_delete on public.channel_posts
  for delete to authenticated
  using (author_id = auth.uid() or public.is_admin());

-- Followers: everyone reads (follower counts); follow/unfollow as yourself.
drop policy if exists channel_followers_read on public.channel_followers;
create policy channel_followers_read on public.channel_followers
  for select to authenticated using (true);
drop policy if exists channel_followers_insert on public.channel_followers;
create policy channel_followers_insert on public.channel_followers
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists channel_followers_delete on public.channel_followers;
create policy channel_followers_delete on public.channel_followers
  for delete to authenticated using (user_id = auth.uid());

-- ---------- Admin access ----------
-- Reports were admin-read only (reports_read_admin); let admins also
-- update (e.g. annotate/resolve) and delete them.
drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists reports_delete_admin on public.reports;
create policy reports_delete_admin on public.reports
  for delete to authenticated using (public.is_admin());

-- Admins can read all messages / conversations / members (dashboard
-- totals and moderation), on top of the member-only read policies.
drop policy if exists messages_read_admin on public.messages;
create policy messages_read_admin on public.messages
  for select to authenticated using (public.is_admin());
drop policy if exists conversations_read_admin on public.conversations;
create policy conversations_read_admin on public.conversations
  for select to authenticated using (public.is_admin());
drop policy if exists members_read_admin on public.conversation_members;
create policy members_read_admin on public.conversation_members
  for select to authenticated using (public.is_admin());

-- ---------- Indexes ----------
create index if not exists messages_expires_idx
  on public.messages (expires_at);
create index if not exists stories_expires_idx
  on public.stories (expires_at);
create index if not exists stories_user_created_idx
  on public.stories (user_id, created_at desc);
create index if not exists calls_caller_created_idx
  on public.calls (caller_id, created_at desc);
create index if not exists calls_callee_created_idx
  on public.calls (callee_id, created_at desc);
create index if not exists profiles_last_seen_idx
  on public.profiles (last_seen_at);
-- Unique: also serves as the profiles(username) lookup index.
create unique index if not exists profiles_username_idx
  on public.profiles (username);
create index if not exists channel_posts_channel_created_idx
  on public.channel_posts (channel_id, created_at desc);
create index if not exists channel_followers_user_idx
  on public.channel_followers (user_id);

-- ---------- Grants (RLS policies need table privileges too) ----------
grant select, insert, update on public.calls to authenticated;
grant select, insert, delete on public.stories to authenticated;
grant select, insert, update, delete on public.channels to authenticated;
grant select, insert, delete on public.channel_posts to authenticated;
grant select, insert, delete on public.channel_followers to authenticated;

-- ---------- Realtime ----------
-- Add the new tables to the realtime publication (ignore error if a table
-- was already added, e.g. on a re-run).
do $$
begin
  alter publication supabase_realtime add table public.calls;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.stories;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.channel_posts;
exception when duplicate_object then null;
end $$;

-- Full old-row images so update/delete events carry enough to filter on
-- (call status changes, story/post removal), same as messages/members.
alter table public.calls replica identity full;
alter table public.stories replica identity full;
alter table public.channel_posts replica identity full;

-- Spoken languages (multi-select chips in profile)
alter table public.profiles add column if not exists languages jsonb not null default '[]'::jsonb;

-- Photo reactions (see photo-reactions.sql)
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

-- Security fixes (see security-fix.sql)
-- MyLine security fixes (re-runnable). Run AFTER pushing the matching app
-- code (public_profiles + signed chat-file URLs); the new app also works
-- before this runs (falls back to profiles / public URLs).
--
-- 1) CRITICAL: phone/email were readable by every signed-in user via
--    profiles_read using(true). Now profiles select = own row or admin,
--    and everyone else is read through public_profiles (no phone/email,
--    no private settings; lat/lng only when sharing, last_seen masked
--    when hidden).
-- 2) Group permissions: only conversation creator (or admin) can add
--    members. Direct/group creation still works (creator inserts rows).
-- 3) chat-files bucket -> private. Signed URLs are minted by the app;
--    storage select allowed only for own folder, admins, or members of
--    a conversation containing a message referencing the file
--    (attachment_url = path, or legacy public URL ending in the path).

-- Ensure columns the view references exist (idempotent).
alter table public.profiles add column if not exists area text default '';
alter table public.profiles add column if not exists lat numeric;
alter table public.profiles add column if not exists lng numeric;
alter table public.profiles add column if not exists share_location boolean not null default false;
alter table public.profiles add column if not exists gender text default '';
alter table public.profiles add column if not exists age int;
alter table public.profiles add column if not exists bio text default '';
alter table public.profiles add column if not exists photo_url text default '';
alter table public.profiles add column if not exists looking_for text not null default 'friends';
alter table public.profiles add column if not exists photos jsonb not null default '[]'::jsonb;
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists last_seen_at timestamptz;
alter table public.profiles add column if not exists hide_last_seen boolean not null default false;
alter table public.profiles add column if not exists hide_online boolean not null default false;
alter table public.profiles add column if not exists banned boolean not null default false;
alter table public.profiles add column if not exists languages jsonb not null default '[]'::jsonb;

-- 1) Public view (owner-run, bypasses profiles RLS by design; the column
--    list is the privacy boundary). No phone, no email, no
--    read_receipts_off / notif_sound.
create or replace view public.public_profiles as
select
  id, display_name, factory, role, created_at,
  area,
  case when share_location then lat end as lat,
  case when share_location then lng end as lng,
  share_location, gender, age, bio, photo_url, looking_for, photos,
  username,
  case when hide_last_seen or hide_online then null else last_seen_at end
    as last_seen_at,
  hide_last_seen, hide_online, banned, languages
from public.profiles;

revoke all on public.public_profiles from public, anon;
grant select on public.public_profiles to authenticated;

-- Profiles table: own row or admin only.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

-- 2) Only the conversation creator (or an admin) may add members.
drop policy if exists members_insert on public.conversation_members;
create policy members_insert on public.conversation_members
  for insert to authenticated
  with check (
    public.is_admin()
    or exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.created_by = auth.uid()
    )
  );

-- 3) chat-files: private bucket + member-only signed-URL access.
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-files', 'chat-files', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;

drop policy if exists chat_files_public_read on storage.objects;
drop policy if exists chat_files_member_read on storage.objects;
create policy chat_files_member_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'chat-files'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_admin()
      or exists (
        select 1 from public.messages m
        where public.is_member(m.conversation_id)
          and (m.attachment_url = storage.objects.name
               or m.attachment_url like '%/chat-files/' || storage.objects.name)
      )
    )
  );
-- insert/update/delete own-folder policies from schema.sql stay as-is.


-- ===== News + Q&A (supabase/news-qa.sql) =====
-- MyLine News + Q&A for Myanmar workers in Thailand.
-- Two categories: 'documents' (passport / visa / work permit) and 'jobs'.
-- News: admins post, every signed-in user reads / reacts / comments.
-- Q&A: anyone asks, anyone answers, asker or admin marks the best answer.
-- Run once on the MyLine Supabase project (re-runnable).
-- The app is tolerant until this is run (sections simply show empty).

create table if not exists public.news_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in ('documents','jobs')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null check (char_length(body) between 1 and 5000),
  image_url text not null default '' check (char_length(image_url) <= 2000),
  link_url text not null default '' check (char_length(link_url) <= 2000),
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists news_posts_feed_idx
  on public.news_posts (pinned desc, created_at desc);
create index if not exists news_posts_category_idx
  on public.news_posts (category, created_at desc);

create table if not exists public.news_reactions (
  post_id uuid not null references public.news_posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  reaction text not null default '❤️' check (reaction in ('❤️','👍','😂','😮','😢','🙏')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.news_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.news_posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists news_comments_post_idx
  on public.news_comments (post_id, created_at);

create table if not exists public.qa_questions (
  id uuid primary key default gen_random_uuid(),
  asker_id uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in ('documents','jobs')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists qa_questions_feed_idx
  on public.qa_questions (created_at desc);
create index if not exists qa_questions_category_idx
  on public.qa_questions (category, created_at desc);

create table if not exists public.qa_answers (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.qa_questions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  is_best boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists qa_answers_question_idx
  on public.qa_answers (question_id, created_at);
-- At most one best answer per question.
create unique index if not exists qa_answers_one_best_idx
  on public.qa_answers (question_id) where is_best;

alter table public.news_posts enable row level security;
alter table public.news_reactions enable row level security;
alter table public.news_comments enable row level security;
alter table public.qa_questions enable row level security;
alter table public.qa_answers enable row level security;

-- News posts: everyone signed in reads; only admins post/edit/delete.
drop policy if exists news_posts_read on public.news_posts;
create policy news_posts_read on public.news_posts
  for select to authenticated using (true);
drop policy if exists news_posts_insert on public.news_posts;
create policy news_posts_insert on public.news_posts
  for insert to authenticated
  with check (author_id = auth.uid() and public.is_admin());
drop policy if exists news_posts_update on public.news_posts;
create policy news_posts_update on public.news_posts
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists news_posts_delete on public.news_posts;
create policy news_posts_delete on public.news_posts
  for delete to authenticated using (public.is_admin());

-- News reactions: counts readable by all; own reaction only.
drop policy if exists news_reactions_read on public.news_reactions;
create policy news_reactions_read on public.news_reactions
  for select to authenticated using (true);
drop policy if exists news_reactions_insert on public.news_reactions;
create policy news_reactions_insert on public.news_reactions
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists news_reactions_update on public.news_reactions;
create policy news_reactions_update on public.news_reactions
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists news_reactions_delete on public.news_reactions;
create policy news_reactions_delete on public.news_reactions
  for delete to authenticated using (user_id = auth.uid());

-- News comments: read all; write own; delete own or admin.
drop policy if exists news_comments_read on public.news_comments;
create policy news_comments_read on public.news_comments
  for select to authenticated using (true);
drop policy if exists news_comments_insert on public.news_comments;
create policy news_comments_insert on public.news_comments
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists news_comments_delete on public.news_comments;
create policy news_comments_delete on public.news_comments
  for delete to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Q&A questions: read all; ask as yourself; edit/delete own or admin.
drop policy if exists qa_questions_read on public.qa_questions;
create policy qa_questions_read on public.qa_questions
  for select to authenticated using (true);
drop policy if exists qa_questions_insert on public.qa_questions;
create policy qa_questions_insert on public.qa_questions
  for insert to authenticated with check (asker_id = auth.uid());
drop policy if exists qa_questions_update on public.qa_questions;
create policy qa_questions_update on public.qa_questions
  for update to authenticated
  using (asker_id = auth.uid() or public.is_admin())
  with check (asker_id = auth.uid() or public.is_admin());
drop policy if exists qa_questions_delete on public.qa_questions;
create policy qa_questions_delete on public.qa_questions
  for delete to authenticated
  using (asker_id = auth.uid() or public.is_admin());

-- Q&A answers: read all; answer as yourself; delete own or admin.
-- Update (best-answer marking / editing) is allowed for the answer's
-- author, the question's asker, or an admin.
drop policy if exists qa_answers_read on public.qa_answers;
create policy qa_answers_read on public.qa_answers
  for select to authenticated using (true);
drop policy if exists qa_answers_insert on public.qa_answers;
create policy qa_answers_insert on public.qa_answers
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists qa_answers_update on public.qa_answers;
create policy qa_answers_update on public.qa_answers
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin() or exists (
    select 1 from public.qa_questions q
    where q.id = question_id and q.asker_id = auth.uid()))
  with check (user_id = auth.uid() or public.is_admin() or exists (
    select 1 from public.qa_questions q
    where q.id = question_id and q.asker_id = auth.uid()));
drop policy if exists qa_answers_delete on public.qa_answers;
create policy qa_answers_delete on public.qa_answers
  for delete to authenticated
  using (user_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.news_posts to authenticated;
grant select, insert, update, delete on public.news_reactions to authenticated;
grant select, insert, update, delete on public.news_comments to authenticated;
grant select, insert, update, delete on public.qa_questions to authenticated;
grant select, insert, update, delete on public.qa_answers to authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['news_posts','news_reactions','news_comments',
                             'qa_questions','qa_answers']
  loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then null;
    end;
    execute format('alter table public.%I replica identity full', tbl);
  end loop;
end $$;

-- Harayo AI auto-answers in Q&A (see supabase/news-qa.sql).
alter table public.qa_answers
  add column if not exists is_ai boolean not null default false;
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
