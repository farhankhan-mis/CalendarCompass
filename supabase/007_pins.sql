-- Calendar Compass: sync the items a person has pinned as their picks.
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- Until this is run the app keeps syncing as before, and pins stay on the device
-- where they were made. They upload by themselves on the first sync afterwards.

alter table public.task_meta
  add column if not exists pinned boolean not null default false;

-- Tell the API layer about the new column straight away.
notify pgrst, 'reload schema';
