-- Canvas Compass: sync how long work really took and when it was finished.
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- These feed the Insights tab and the planner's learned estimates on every device.
-- Until this is run the app keeps syncing as before, and those two details stay
-- on the device where they were recorded.

alter table public.task_meta
  add column if not exists actual_minutes integer,
  add column if not exists completed_at timestamptz;

alter table public.task_meta drop constraint if exists task_meta_actual_minutes_range;
alter table public.task_meta add constraint task_meta_actual_minutes_range
  check (actual_minutes is null or (actual_minutes between 1 and 6000));

-- Tell the API layer about the new columns straight away.
notify pgrst, 'reload schema';
