-- Calendar Compass: sections (Canvas Compass / Life Compass) and the feedback form.
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- Until this is run the app keeps syncing as before: schoolwork syncs, items added
-- by hand in Life Compass wait on the device, and the feedback form says it is not
-- switched on yet.

-- 1. Which half of the app each item belongs to. Everything saved so far is schoolwork.
alter table public.tasks
  add column if not exists section text not null default 'canvas';

alter table public.tasks drop constraint if exists tasks_section_known;
alter table public.tasks add constraint tasks_section_known
  check (section in ('canvas', 'life'));

-- 2. Feedback: a signed-in person may add messages. Nobody can read them through the
--    app, not even their own; you read them here in the dashboard (Table Editor > feedback).
create table if not exists public.feedback (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  rating      smallint    not null check (rating between 1 and 5),
  kind        text        not null check (kind in ('problem', 'idea', 'praise')),
  message     text        not null check (char_length(message) between 1 and 2000),
  app_version text        not null default '' check (char_length(app_version) <= 20),
  created_at  timestamptz not null default now()
);

alter table public.feedback enable row level security;

revoke all on public.feedback from anon, authenticated;
grant insert on public.feedback to authenticated;

drop policy if exists "add my own feedback" on public.feedback;
create policy "add my own feedback" on public.feedback
  for insert to authenticated
  with check (user_id = auth.uid());
-- No select, update or delete policy: those are refused for everyone using the app.

-- 3. At most five messages per person per day, so the form cannot be flooded.
create or replace function public.canvas_compass_feedback_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.feedback
      where user_id = new.user_id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'feedback limit reached for today';
  end if;
  return new;
end;
$$;

revoke all on function public.canvas_compass_feedback_limit() from public, anon, authenticated;

drop trigger if exists feedback_limit on public.feedback;
create trigger feedback_limit
  before insert on public.feedback
  for each row execute function public.canvas_compass_feedback_limit();

-- Tell the API layer about the new column and table straight away.
notify pgrst, 'reload schema';
