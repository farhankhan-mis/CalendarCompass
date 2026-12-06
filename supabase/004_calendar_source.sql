-- Canvas Compass: remember which import each assignment came from.
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- This lets the Calendars tab show the same list of imports on every device.
-- The value is only the date and time of the import; file names are never stored.
-- Until this is run the app keeps syncing as before, and the list of imports
-- stays on the device that made them.

alter table public.tasks
  add column if not exists source text not null default '';

alter table public.tasks drop constraint if exists tasks_source_length;
alter table public.tasks add constraint tasks_source_length check (char_length(source) <= 64);

-- Tell the API layer about the new column straight away.
notify pgrst, 'reload schema';
