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

-- Harayo AI auto-answers in Q&A: posted by the asker's client right
-- after the question, flagged is_ai so the UI shows "🤖 Harayo AI"
-- instead of the asker's name. Insert policy already requires
-- user_id = auth.uid(), so no policy change is needed.
alter table public.qa_answers
  add column if not exists is_ai boolean not null default false;
