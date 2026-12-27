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

-- Chat-list actions: delete-for-me (hidden_at; chat reappears when a newer
-- message arrives) + restrict (muted section, no unread badge). Stored on
-- my own member row; members_update_own policy above already covers updates.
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
