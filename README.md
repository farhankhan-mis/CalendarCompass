# Canvas Compass

[![Tests](https://github.com/farhankhan-mis/canvas-compass/actions/workflows/test.yml/badge.svg)](https://github.com/farhankhan-mis/canvas-compass/actions/workflows/test.yml)

A private, browser-based schoolwork planner that imports a Canvas LMS `.ics` calendar export. **[Open the app](https://farhankhan-mis.github.io/canvas-compass/)**

Every push runs the automated tests on GitHub; the badge above shows whether the latest version passes.

## Run it

Requires Node.js 22 or newer. There is nothing to install.

```powershell
npm start
```

Then open `http://localhost:4173` and choose the `.ics` file downloaded from Canvas.

```powershell
npm test
```

runs the parser, planner, and sync tests.

## Files

- `index.html`, `styles.css`: interface
- `app.js`: page rendering, storage, and interactions
- `planner.js`: pure state and planning logic (priority, daily plan, import merge, saved-data migration)
- `ics-parser.js`: Canvas calendar parser
- `config.js`: the two public Supabase values that switch sync on (empty by default)
- `supabase-client.js`: small sign-in and database client (no dependencies)
- `sync-core.js`: merge rules and the sync routine
- `sync-ui.js`: sign-in dialog, status line, and sync scheduling
- `supabase/schema.sql`: database tables and row-level security
- `supabase/002_invites_limits_account_deletion.sql`: invite list, per-account storage cap, and account deletion
- `supabase/003_two_step_sign_in.sql`: makes the database require the authenticator code for accounts that switched two-step sign-in on
- `supabase/004_calendar_source.sql`: lets the list of imported files sync between devices
- `password-check.js`: rules for new passwords, including the leaked-password check
- `privacy.html`: plain-language privacy page linked from the sync dialog
- `sw.js`, `manifest.webmanifest`, `icons/`: installable, offline-capable PWA
- `serve.mjs`: local development server
- `test-parser.mjs`, `test-planner.mjs`, `test-sync.mjs`: tests

## Phone access

The interface is responsive and includes a web app manifest plus offline service worker. Once it is hosted over HTTPS, open it on a phone and choose **Add to Home Screen** (iPhone/Safari) or **Install app** (Android/Chrome). Canvas calendar files can be imported from the phone's Files app.

The service worker serves the saved copy first and refreshes it in the background, so a new release appears the second time the app is opened. When changing cached files, bump `CACHE` in `sw.js`.

## Privacy

- The calendar file is parsed in the browser and is never uploaded.
- Assignments, effort estimates, notes, and completion state are stored in browser `localStorage`.
- Links from the calendar are only kept if they are `http` or `https`.
- Reset data removes that browser-local copy.
- The private Canvas calendar-feed URL is never requested, stored, or placed in source code.
- Sync is off unless `config.js` is filled in and you sign in. When it is on, each assignment's title, course, due date, and link, plus your completion, effort, and notes, are stored in your own Supabase project. The `.ics` file and assignment descriptions are never uploaded.
- "Delete my account and synced data" in the sync dialog removes the login and everything it synced. Signing out keeps the device copy.
- Whoever runs the Supabase project can see synced data in its dashboard. `privacy.html` tells users this in plain words.
- A Content-Security-Policy limits network access to this site, `*.supabase.co`, and `api.pwnedpasswords.com` (the leaked-password list; only the first five characters of a password's SHA-1 fingerprint are sent to it).

## Set up sync (optional)

You need a free Supabase account. Dashboard labels change now and then; the names below may differ slightly.

1. **Create a project** at supabase.com. It asks for a database password: generate one, keep it in a password manager, and never put it in this repository. The app does not use it.
2. **Create the tables.** Open SQL Editor, paste the contents of `supabase/schema.sql`, and run it.
3. **Set up password sign-in.** Under Authentication > Sign In / Providers > Email, turn off "Confirm email" so creating an account sends no email. Sign-in is by email and password; nothing is emailed, so Supabase's low email sending limit does not apply and sign-in works inside an installed phone app. To control who can create an account, see "Inviting people" below. If you forget the password, "Forgot password? Email me a sign-in link" signs you in by email (open the link on a computer, or paste it into the box in an installed phone app), after which you can set a new password in the sync dialog.
4. **Allow your site.** Under Authentication > URL Configuration, set Site URL to the deployed HTTPS address and add `http://localhost:4173` to Redirect URLs for local testing.
5. **Fill in `config.js`.** From Project Settings > API, copy the Project URL and the **publishable** key (older projects: "anon" key). These two values are meant to be public. Never use the secret / service_role key; the app refuses to start sync if it sees one.
6. **Check it.** Run `npm start`, choose "Sync devices", sign in, then sign in on a second browser and confirm a completed assignment appears there.

To confirm the protection works, open Table Editor: every row should carry your user id, and both tables should show row-level security enabled.

Limits to know: free projects pause after a period with no activity (unpause from the dashboard; the app keeps working locally meanwhile), and Supabase's built-in email sender allows only a few messages per hour.

## Inviting people

By default anyone with the site address can create their own account and link their devices by signing in on each; nothing is needed from you. Still run the SQL file in step 1, which adds the storage cap and account deletion.

Steps 2 to 4 are optional: they switch on an invite list so only addresses you add can create an account.

1. **Run the second SQL file.** In SQL Editor, paste the contents of `supabase/002_invites_limits_account_deletion.sql` and run it.
2. **Switch the invite list on.** Under Authentication > Hooks, add a "Before User Created" hook of type Postgres function, schema `public`, function `canvas_compass_before_user_created`, and enable it. Until this is on, anyone can sign up.
3. **Add people.** In Table Editor > `invited_emails`, insert a row with the person's email address in lowercase. Add your own address too. Removing a row stops new sign-ups with that address; it does not remove an existing account.
4. **Keep sign-ups on.** "Allow new users to sign up" stays on and "Confirm email" stays off. The hook is what keeps strangers out.
5. **Send them the site address.** They choose "Sync devices", enter their email and a password, and press "Create a new account".

Things to know while there is no email-sending service:

- Supabase's built-in email only reaches members of your Supabase organization, so "Forgot password?" works for you but not for the people you invite.
- If someone you invited forgets their password, delete their user under Authentication > Users and ask them to create the account again. Their device still holds their data and uploads it after they sign in.
- Addresses are not verified. Only invite addresses you know belong to the person.
- Each account can hold 5000 assignments. Anyone can delete their own account from the sync dialog.

Opening this to a school needs more than this: an email-sending service (for password resets and verified addresses) and the school's own IT and privacy review.

## Account security

- **Passwords.** New passwords need 12 or more characters and are refused if they appear in the Have I Been Pwned list of leaked passwords. The app enforces this; to make Supabase enforce the length too, set the minimum password length to 12 under Authentication > Sign In / Providers > Email.
- **Two-step sign-in.** Anyone can switch it on in the sync dialog and link an authenticator app. Run `supabase/003_two_step_sign_in.sql` once in SQL Editor so the database itself refuses a password-only sign-in for those accounts. Without that file the app still asks for the code, but the database does not insist on it.
- **Sign out on all my devices.** Ends every sign-in for the account. A device that is already open can keep syncing for up to an hour, until its current pass expires.
- **Show / Hide** beside each password box.

If someone loses the phone with their authenticator app, reset them from SQL Editor (they can then sign in with their password and switch it on again):

```sql
delete from auth.mfa_factors
where user_id = (select id from auth.users where email = 'their@email.example');
```

## How sync resolves conflicts

Each assignment, and each assignment's completion/effort/notes, is merged separately. The most recently changed copy wins, judged by the device clock at the time of the change, and the database refuses to replace a newer row with an older one. Changes made offline are uploaded on the next launch or when the connection returns.

## Tabs

- **Today:** the next move, today's plan, and course totals.
- **Assignments:** the full list with search and filters.
- **Calendars:** add a Canvas file and see each import. Removing an import removes the assignments it brought in, and Restore brings them back. Imports are identified only by when they were added; the file name is never kept, because a Canvas download can carry the private feed token in its name. Run `supabase/004_calendar_source.sql` once so the list matches on every device; until then sync works as before and each device only knows its own imports.
- **Settings:** sync and account, default study time, theme, celebration effects, install, and erasing the device copy. Settings stay on the device.

## Saved data format (version 3)

Stored under the `canvas-compass-v1` key; older data is upgraded automatically on load.

- `tasks[]`: `uid`, `title`, `course`, `description`, `url`, `due`, `source`, `updatedAt`, `deleted`
- `meta[uid]`: `completed`, `effort`, `notes`, `updatedAt`

`updatedAt` changes only when a record's content changes, and removing an assignment sets `deleted` instead of erasing it. Both exist so that two devices can later merge their copies record by record, newest change winning.

## Current scope

- Imports and merges updated Canvas calendar exports
- Shows deadlines, overdue work, course totals, and seven-day workload
- Builds a priority-based daily study plan using available time
- Tracks completion, effort estimates, and notes locally
- Lets you remove (and restore) calendar entries that are not real assignments
- Links back to Canvas when the calendar event includes a URL

## Roadmap

1. ~~Bug fixes and sync-ready data model~~ (done, version 0.2)
2. ~~Optional sign-in and cross-device sync with Supabase~~ (done, version 0.3)
3. ~~HTTPS deployment on GitHub Pages and iPhone install~~ (done; Android install still untested)
4. Ready for friends and family: invite list, storage cap, account deletion, privacy page (version 0.4)
5. ~~Stronger passwords, two-step sign-in, sign out everywhere, new look, check-off effects~~ (version 0.5)
6. ~~Tabs (Today, Assignments, Calendars, Settings) and removing a calendar added by mistake~~ (version 0.6)
7. Later: email-sending service for password resets, then a school pilot after its IT and privacy review.

Canvas calendar feeds may not include full instructions or submission status. A future Claude integration can summarize assignment details that the student deliberately provides, without exposing the private calendar URL.
