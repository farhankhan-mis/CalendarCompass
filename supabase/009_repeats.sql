-- Calendar Compass: Life items that repeat (every day, week, two weeks, month or year).
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- repeats holds how often an item comes round again: '' for never, or daily, weekly,
-- biweekly, monthly or yearly. Monthly and yearly may carry the day they belong on
-- (monthly:31), so a short month does not move them for good. Until this is run a
-- repeating item still syncs, but only the device where it was made knows it repeats.

alter table public.tasks
  add column if not exists repeats text not null default '';

alter table public.tasks drop constraint if exists tasks_repeats_known;
alter table public.tasks add constraint tasks_repeats_known
  check (repeats ~ '^((daily|weekly|biweekly|monthly|yearly)(:[0-9]{1,2})?)?$');

-- Tell the API layer about the new column straight away.
notify pgrst, 'reload schema';
