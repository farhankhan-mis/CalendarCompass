-- Canvas Compass: make two-step sign-in count at the database.
-- Run once in the Supabase dashboard (SQL Editor) AFTER schema.sql and
-- 002_invites_limits_account_deletion.sql. Safe to run again.
--
-- Without this file the app still asks for the authenticator code, but the
-- database would accept a password-only sign-in made outside the app. With it,
-- an account that has switched two-step sign-in on can only read, change, or
-- delete its data from a sign-in that passed the code.
-- Accounts that have not switched it on are unaffected.

-- True when this request may touch the signed-in account's data.
create or replace function public.canvas_compass_two_step_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors
        where user_id = auth.uid() and status = 'verified'
      );
$$;

revoke execute on function public.canvas_compass_two_step_ok() from public, anon;
grant execute on function public.canvas_compass_two_step_ok() to authenticated;

-- "Restrictive" means this is required in addition to the existing "own rows" rule.
drop policy if exists "two-step sign-in when switched on" on public.tasks;
create policy "two-step sign-in when switched on" on public.tasks
  as restrictive for all to authenticated
  using ((select public.canvas_compass_two_step_ok()))
  with check ((select public.canvas_compass_two_step_ok()));

drop policy if exists "two-step sign-in when switched on" on public.task_meta;
create policy "two-step sign-in when switched on" on public.task_meta
  as restrictive for all to authenticated
  using ((select public.canvas_compass_two_step_ok()))
  with check ((select public.canvas_compass_two_step_ok()));

-- Deleting the account needs the same proof.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;
  if not public.canvas_compass_two_step_ok() then
    raise exception 'Enter your two-step sign-in code first.';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
