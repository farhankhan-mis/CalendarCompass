-- Calendar Compass: remember when a person has moved a Canvas assignment's due date.
-- Run once in the Supabase dashboard (SQL Editor) after the earlier files. Safe to run again.
--
-- canvas_due holds the date Canvas gave an assignment whose date the person changed.
-- With it, the change survives adding a new Canvas file on any device, and the app can
-- tell when the date in Canvas itself has moved. Until this is run the changed date still
-- syncs, but only the device where it was changed protects it from a new Canvas file.

alter table public.tasks
  add column if not exists canvas_due timestamptz;

-- Tell the API layer about the new column straight away.
notify pgrst, 'reload schema';
