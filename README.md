# Calendar Compass

[![Tests](https://github.com/farhankhan-mis/CalendarCompass/actions/workflows/test.yml/badge.svg)](https://github.com/farhankhan-mis/CalendarCompass/actions/workflows/test.yml)

A private, browser-based planner for schoolwork and everyday life. It imports Canvas LMS `.ics` calendar exports and lets you add anything else by hand. (The project began as Canvas Compass.) **[Open the app](https://farhankhan-mis.github.io/CalendarCompass/)**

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
- `supabase/005_time_tracking.sql`: lets time taken and finish times sync between devices
- `supabase/006_sections_and_feedback.sql`: the Canvas/Life section of each item, and the feedback table
- `insights.js`: the numbers behind the Progress tab
- `reminders.js`: builds the calendar file of deadline alerts
- `quickadd.js`: reads a typed line into a Life item
- `life-import.js`: reads calendar files, pasted lists and .txt/.csv files into Life items
- `guide.js`: the steps of the "Already have a calendar?" guide
- `backup.js`: saves everything to a backup file and restores from one
- `password-check.js`: rules for new passwords, including the leaked-password check
- `privacy.html`: plain-language privacy page linked from the sync dialog
- `sw.js`, `manifest.webmanifest`, `icons/`: installable, offline-capable PWA
- `serve.mjs`: local development server
- `test-parser.mjs`, `test-planner.mjs`, `test-sync.mjs`, `test-insights.mjs`, `test-sections.mjs`, `test-week.mjs`, `test-focus.mjs`: tests, run on every push by `.github/workflows/test.yml`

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

## Sections and tabs

The app has two sections. **School** is schoolwork, filled from Canvas calendar files. **Life** is everything else, added by hand. Either can be switched off in Settings (a non-student can hide School); nothing is deleted. In the code they are still called `canvas` and `life`, and the pages keep their old addresses.

- **Home:** one list across both sections, and a card leading into each.
- **School:** To do, Calendar, All work, and Canvas file. Work that was already due before the day a file is added is left out, with a button to add it anyway, because Canvas does not say what was handed in. Removing a file removes the assignments it brought in, and Restore brings them back. Files are identified only by when they were added; the file name is never kept, because a Canvas download can carry the private feed token in its name.
- **Life:** To do, Calendar, All items, and Bring in.
- **Progress:** finished work per week, on-time rate, and days in a row. Time charts appear only for people who switch on the "how long did it take?" question.
- **Settings:** account, look, help and phone install first; reminders, sections, backup and the rest under "More settings". Settings stay on the device.

A five-step tour opens on first use and turns the app to each tab as it describes it. It can be skipped or replayed from Settings ("Show me around"), and each tab has a "How this page works" link that replays only that tab's steps.

## Feedback

Settings → Send feedback saves a 1–5 rating, a type (problem, idea, praise) and a message to the `feedback` table. It requires sign-in, is limited to five messages per person per day, and can only be read in the Supabase dashboard (Table Editor → feedback); the app can add rows but never read them. Run `supabase/006_sections_and_feedback.sql` once to switch it on.

Until that file is run, sync keeps working for schoolwork, and items added in Life wait on the device where they were made rather than risk reaching other devices mislabelled as schoolwork.

## The weekly compass

Each plan opens with a compass that starts the week in pieces. Every item ticked off puts a piece back, clockwise from north, so the repaired share always equals the share of the week's work that is finished. The week runs Monday to Sunday; unfinished items from earlier weeks carry in, and items without a date are left out. The drawing is plain SVG from `compass.js`, the count is always written beside it, and the movement is skipped when the device asks for reduced motion or celebrations are switched off in Settings.

Each tick is shown as a hit on the compass: a jolt, sparks where the piece moved, a ring of light and a kicked needle. If no compass is in view, a small one appears in the corner for a moment. A slow chart (a turning compass rose and drifting depth lines) sits behind every page. All movement stops when Effects is switched off in Settings or the device asks for reduced motion.

## Focus, picks and putting things back

- **Numbers and filters:** folded under the compass on every list. Show only some classes or lists, or only what is important. The compass still counts everything due this week.
- **Important:** a tick box in the edit screen. Important things go to the top of their day. (Stored as `pinned`; syncs once `supabase/007_pins.sql` has been run.)
- **Finished this week:** folded at the end of every list. Tapping a green tick puts something back.
- **Adding and editing:** one screen for both. It asks what and when; list, repeats, start and end, notes and the rest are under "More options". Typing `pay rent friday 5pm every month #Bills` as the name fills in the day, time, repeat and list (`quickadd.js`, read on the device), says what will be saved, and offers to keep the exact words instead.
- **Changed dates:** moving a Canvas assignment's date keeps the date Canvas gave. Adding the Canvas file again leaves your date alone unless the instructor has moved the deadline, in which case the new official date takes over and the app says so. The "date changed" mark syncs once `supabase/008_changed_dates.sql` has been run; the new date itself syncs either way.
- **Repeating items:** a Life item can repeat every day, week, two weeks, month or year. Ticking it off adds the next occurrence on its next date; putting it back takes that one away. The rhythm syncs once `supabase/009_repeats.sql` has been run; the items themselves sync either way.
- **Manage lists:** rename a Life list, merge it into another, or delete it and move or remove its items. Starter lists are offered while Life is empty.
- **Events:** a Life item with a start and an end (`dentist tuesday 3pm-4pm`, or "It has a start and an end" under More options). Saving one that overlaps another event shows a warning first, and repeating events are followed forward, so a one-off appointment is checked against a weekly class weeks ahead. The end time syncs once `supabase/010_events.sql` has been run; until then other devices show the event as a task due at its start.
- **Import (Life):** the Bring in page reads a calendar file (.ics) from Apple, Google or Outlook, a pasted list, or a .txt or .csv file, and shows what it found before adding anything. Timed entries become events, all-day entries become dated items, and simple repeats carry over; unusual repeats come in once and entries already over are left out. Everything is read on the device (`life-import.js`). It is a one-time copy, not a live link. Adding the same calendar file again updates items instead of duplicating them, and each import can be removed or restored as a whole.
- **Calendar:** Home, School and Life each have a month view. Finished items stay on their day crossed out, repeats show ahead faintly, and tapping a day lists its items with the same tick and Edit button as the lists.
- **Already have a calendar?:** a guide with numbered steps for getting a calendar out of Canvas, Google Calendar, Apple Calendar, Outlook, or an app with no export, ending on the page that reads it. It opens from the welcome screen, the end of the first-run tour, the empty School and Life screens, the pages that read files, and Settings.
- **Week headings:** the All work and All items pages group work under Overdue, Due this week, one heading per later week, No date, and Finished. Tapping a class or list on a plan opens that page showing only it.
- **Finishing the week:** ticking the last item glides the page to the compass, the last piece snaps in, and three rings of light spread out from it.

## The list

Every open task appears exactly once, under when it is due: Overdue, Today, Tomorrow, Later this week, Next week, Later, or Any time (no date). The first one is shown on its own as "Do this first". Earlier versions spread work over the days by minutes per day, which listed one task several times; testers found that confusing, so it was removed in 1.5.0.

The "how long did it take?" question is off by default. Switched on in Settings, its answers feed the time charts on Progress. Run `supabase/005_time_tracking.sql` once so they sync.

## Your own colors

Settings → How it looks → "Choose my own colors" offers eight ready sets and three pickers: background, buttons and tabs, and highlights. A small sample shows the result, and "Try them on the whole app first" puts them on every page with a bar to keep them or go back; nothing is saved until then. `colors.js` works out every other color from those three and keeps all words at a contrast of 4.5 to 1 or better, whatever is picked (`test-colors.mjs` checks this over hundreds of combinations). Red still means late and green still means done. The choice stays on the device.

## Keeping sync awake

Supabase pauses free projects that are quiet for about a week. `.github/workflows/keepalive.yml` runs `keepalive.mjs` on Mondays and Thursdays: two small requests using only the public address and publishable key, with no sign-in. If the project does not answer, the run fails and GitHub sends an email. GitHub switches scheduled runs off after 60 days with no changes to the repository; it emails first, and Actions → Keep sync awake → Enable brings it back.

## Deadline reminders

Settings → More settings → Reminders writes your open deadlines to a calendar file with an alert on each (the evening before, 24 hours before, or 2 hours before) and hands it to the phone's share sheet, or downloads it on a computer. The phone's own calendar delivers the alerts, so they arrive with the app closed and nothing is sent to a server. Event ids are stable, so adding the file again after a new import updates the same events in most calendar apps.

## Accessibility

Built toward WCAG 2.1 AA: a skip link, focus moved to the page heading on every tab change, visible focus rings, text alternatives for every chart value, status messages announced to screen readers, text of 15 pixels or more nearly everywhere, buttons at least 44 pixels high, reduced-motion support, and light and dark themes. Not yet audited with a screen reader by a person who relies on one.

## Saved data format (version 4)

Stored under the `canvas-compass-v1` key; older data is upgraded automatically on load.

- `tasks[]`: `uid`, `title`, `course` (the course, or the list for a Life item), `description`, `url`, `due`, `section` (`canvas` or `life`), `source`, `updatedAt`, `deleted`. An item with no date carries the far-future date `9999-12-31`.
- `meta[uid]`: `completed`, `effort`, `notes`, `actual` (minutes it really took), `completedAt`, `updatedAt`

`updatedAt` changes only when a record's content changes, and removing an assignment sets `deleted` instead of erasing it. Both exist so that two devices can later merge their copies record by record, newest change winning.

## Current scope

- **School:** reads the Canvas calendar file, leaves out work already past due, merges updated files without duplicating, follows deadline changes, and links back to Canvas
- **Life:** items and events added by hand or in plain words, lists, repeats, clash warnings, and imports from Apple, Google and Outlook calendar files, pasted lists, .txt and .csv
- **One list:** everything once, by when it is due, with what to do first at the top
- **Progress:** the weekly repair compass, charts, and deadline alerts exported to the phone's calendar
- **Local first:** works offline with no account; optional sign-in syncs between devices
- **Safety nets:** backup to a file and restore from it, a notice when a new version is ready, plain messages when storage is full or a file is wrong, and a cap of 500 items per import
- **Help:** a guided tour, per-page help, a guide for bringing in an existing calendar, a privacy page, and a feedback form

## Roadmap

1. ~~Bug fixes and sync-ready data model~~ (done, version 0.2)
2. ~~Optional sign-in and cross-device sync with Supabase~~ (done, version 0.3)
3. ~~HTTPS deployment on GitHub Pages and iPhone install~~ (done; Android install still untested)
4. Ready for friends and family: invite list, storage cap, account deletion, privacy page (version 0.4)
5. ~~Stronger passwords, two-step sign-in, sign out everywhere, new look, check-off effects~~ (version 0.5)
6. ~~Tabs (Today, Assignments, Calendars, Settings) and removing a calendar added by mistake~~ (version 0.6)
7. ~~Week planner with overload warnings and learned estimates, Insights tab, deadline reminders, accessibility pass, tests on every push~~ (version 0.7)
8. ~~Calendar Compass: Canvas and Life sections, overview, adding items by hand, introduction, feedback form~~ (version 0.8)
   - 0.8.1: compass theme (navy, brass and parchment) and the weekly repair compass
   - 0.8.2: focus bar and pins, "Finished this week" with Put back, week headings, class and list click-through, guided tour of every tab
   - 0.8.3: edit any task (date, time needed, time taken, notes) with a pencil and a three-dots menu; changed dates survive re-import
   - 0.9.0: Life basics: quick add in plain words, repeating items, list management, starter lists
   - 1.0.0: events at a set time, clash warnings, time ranges in quick add, events in the week plan and the calendar file
   - 1.1.0: Import page for Life: calendar files from Apple, Google and Outlook, pasted lists, .txt and .csv
   - 1.1.1: "Already have a calendar?" guide for new users; the home-screen name is now Calendar Compass
   - 1.1.2: the message after a tick counts what is left this week, matching the compass
   - 1.1.3: a more broken starting compass, a visible hit on every tick, a corner compass when the real one is out of view, a bigger week finish, and a slow-moving chart background
   - 1.2.0: public-ready polish: backup and restore, update notice, clearer failure messages, import limit, About section, privacy page brought up to date
   - 1.3.0: a Calendar page in Overview, Canvas and Life (month grid, finished items crossed out, tick, pin, edit and the menu from the day list, add on a day), livelier tab changes and a more visible moving background
   - 1.3.1: smoother band of light on tab changes
   - 1.4.0: tidier phone layout (even gaps, rounded cards, pill switch for page tabs, two-by-two number tiles), floating main tabs on phones, and a tab change where the tapped tab zooms forward into its page
   - 1.4.1: the tidy layout and floating main tabs on laptop screens too
   - 1.4.2: tab change retimed, and the background rose no longer snaps back after it
   - 1.5.0: after the first user feedback: one calm look (the moving background and big tab animations are gone), your own colors in Settings, numbers and filters folded away, a five-step tour, and a retry and clearer message when the account server cannot be reached. Canvas files start from today, each task is listed once, one Edit button, one Add something button, plainer words, larger text and buttons, and shorter Settings
   - 1.5.1: drop-downs that match the rest of the app
9. Next: to be decided
10. Later: email-sending service for password resets, then a school pilot after its IT and privacy review.

Canvas calendar feeds may not include full instructions or submission status. A future Claude integration can summarize assignment details that the student deliberately provides, without exposing the private calendar URL.
