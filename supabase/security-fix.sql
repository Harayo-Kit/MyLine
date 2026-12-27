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
