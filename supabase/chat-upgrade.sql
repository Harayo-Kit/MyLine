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
