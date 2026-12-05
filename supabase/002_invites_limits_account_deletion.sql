-- Canvas Compass: sharing with other people.
-- Run once in the Supabase dashboard (SQL Editor) AFTER schema.sql. Safe to run again.
--
-- Adds three things:
--   1. An invite list: only email addresses you add can create an account.
--   2. A storage cap per account.
--   3. A way for a signed-in person to delete their own account and data.
--
-- After running this, switch the invite list on:
--   Authentication > Hooks > "Before User Created" > Postgres function
--   > schema "public", function "canvas_compass_before_user_created" > enable.
-- Until that hook is enabled, the invite list is not enforced.

-- 1. Invite list -----------------------------------------------------------------
-- Add people in Table Editor > invited_emails (use lowercase addresses).
create table if not exists public.invited_emails (
  email    text        primary key check (email = lower(trim(email)) and email <> ''),
  note     text        not null default '',
  added_at timestamptz not null default now()
);

-- Nobody using the app can read or change the list; only you (in the dashboard)
-- and Supabase's sign-up service can.
alter table public.invited_emails enable row level security;
revoke all on public.invited_emails from anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant select on public.invited_emails to supabase_auth_admin;

drop policy if exists "sign-up service reads invites" on public.invited_emails;
create policy "sign-up service reads invites" on public.invited_emails
  for select to supabase_auth_admin using (true);

create or replace function public.canvas_compass_before_user_created(event jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  address text := lower(trim(coalesce(event -> 'user' ->> 'email', '')));
begin
  if address <> '' and exists (select 1 from public.invited_emails where email = address) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'This email has not been invited yet. Ask the person who shared Canvas Compass with you to add it.'
  ));
end;
$$;

revoke execute on function public.canvas_compass_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.canvas_compass_before_user_created(jsonb) to supabase_auth_admin;

-- 2. Storage cap -------------------------------------------------------------------
-- New records are refused once an account holds 5000 in a table. Updates to
-- existing records always go through.
create or replace function public.canvas_compass_row_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  already_there boolean;
  total integer;
begin
  execute format('select exists (select 1 from public.%I where user_id = $1 and uid = $2)', tg_table_name)
    into already_there using new.user_id, new.uid;
  if already_there then
    return new;
  end if;
  execute format('select count(*) from public.%I where user_id = $1', tg_table_name)
    into total using new.user_id;
  if total >= 5000 then
    raise exception 'Canvas Compass stores at most 5000 records per account.';
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_row_limit on public.tasks;
create trigger tasks_row_limit before insert on public.tasks
  for each row execute function public.canvas_compass_row_limit();

drop trigger if exists task_meta_row_limit on public.task_meta;
create trigger task_meta_row_limit before insert on public.task_meta
  for each row execute function public.canvas_compass_row_limit();

-- 3. Delete my account ---------------------------------------------------------------
-- Removes the signed-in person's login. Their rows in tasks and task_meta are
-- removed with it (both tables are declared "on delete cascade").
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
  delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
