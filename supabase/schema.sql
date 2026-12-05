-- Canvas Compass sync schema.
-- Run once in the Supabase dashboard: SQL Editor > New query > paste > Run.
-- Safe to run again: it only creates what is missing and re-applies the policies.

create table if not exists public.tasks (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  uid        text        not null check (char_length(uid) between 1 and 500),
  title      text        not null check (char_length(title) <= 500),
  course     text        not null check (char_length(course) <= 200),
  url        text        not null default '' check (char_length(url) <= 2000),
  due        timestamptz not null,
  deleted    boolean     not null default false,
  updated_at timestamptz not null,               -- when the student's device last changed the record
  synced_at  timestamptz not null default now(), -- when the server last stored it (used for pulling changes)
  primary key (user_id, uid)
);

create table if not exists public.task_meta (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  uid        text        not null check (char_length(uid) between 1 and 500),
  completed  boolean     not null default false,
  effort     integer     not null default 60 check (effort between 1 and 1440),
  notes      text        not null default '' check (char_length(notes) <= 10000),
  updated_at timestamptz not null,
  synced_at  timestamptz not null default now(),
  primary key (user_id, uid)
);

create index if not exists tasks_pull_idx     on public.tasks     (user_id, synced_at, uid);
create index if not exists task_meta_pull_idx on public.task_meta (user_id, synced_at, uid);

-- Newest change wins: a write that is not newer than the stored row is ignored,
-- so a device that was offline for a week cannot overwrite fresher data.
create or replace function public.canvas_compass_sync_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.updated_at <= old.updated_at then
    return null;
  end if;
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists tasks_sync_write on public.tasks;
create trigger tasks_sync_write before insert or update on public.tasks
  for each row execute function public.canvas_compass_sync_write();

drop trigger if exists task_meta_sync_write on public.task_meta;
create trigger task_meta_sync_write before insert or update on public.task_meta
  for each row execute function public.canvas_compass_sync_write();

-- Row-level security: every row belongs to one account and only that account can touch it.
alter table public.tasks     enable row level security;
alter table public.task_meta enable row level security;

revoke all on public.tasks, public.task_meta from anon;
grant select, insert, update, delete on public.tasks, public.task_meta to authenticated;

drop policy if exists "own rows" on public.tasks;
create policy "own rows" on public.tasks
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own rows" on public.task_meta;
create policy "own rows" on public.task_meta
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
