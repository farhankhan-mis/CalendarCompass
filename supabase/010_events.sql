-- Calendar Compass: events, Life items that happen at a set time (a start and an end).
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- ends_at holds when an event finishes; its start is the existing due column. Empty for
-- ordinary tasks. Until this is run an event still syncs, but other devices show it as a
-- task due at its start time.

alter table public.tasks
  add column if not exists ends_at timestamptz;

alter table public.tasks drop constraint if exists tasks_ends_after_start;
alter table public.tasks add constraint tasks_ends_after_start
  check (ends_at is null or ends_at > due);

-- Tell the API layer about the new column straight away.
notify pgrst, 'reload schema';
