import assert from 'node:assert/strict';
import {
  NO_DATE, STATE_VERSION, addItem, buildWeekPlan, editItem, emptyState, expectedMinutes, hasDate, isOverdue,
  learnFactors, listCalendars, mergeImport, migrateState, setCalendarDeleted, updateMeta
} from './planner.js';
import { onTimeRate } from './insights.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError, createClient } from './supabase-client.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const T1 = '2026-12-05T10:00:00.000Z', T2 = '2026-12-05T11:00:00.000Z';

// --- Upgrading saved data: everything from before sections is schoolwork ----------
{
  const old = { version: 3, tasks: [{ uid: 'a', title: 'Essay', course: 'ENG', due: '2026-12-10T05:00:00.000Z', source: T1, updatedAt: T1, deleted: false }], meta: {} };
  const upgraded = migrateState(old);
  assert.equal(upgraded.version, STATE_VERSION);
  assert.equal(upgraded.tasks[0].section, 'canvas');
  assert.equal(upgraded.tasks[0].updatedAt, T1, 'upgrading does not count as a change, so nothing is re-uploaded');
  assert.equal(migrateState({ tasks: [{ uid: 'b', due: T1, section: 'nonsense' }] }).tasks[0].section, 'canvas');
  assert.equal(mergeImport([], [{ uid: 'c', title: 'Quiz', course: 'BIO', due: T1 }], T1).tasks[0].section, 'canvas');
}

// --- Adding and changing items by hand ------------------------------------------
{
  let { tasks, task } = addItem([], { title: '  Pay rent ', list: ' Bills ', due: at(2026, 12, 8, 9) }, 'life-1', T1);
  assert.deepEqual(task, {
    uid: 'life-1', title: 'Pay rent', course: 'Bills', description: '', url: '', due: at(2026, 12, 8, 9).toISOString(),
    section: 'life', source: 'manual', canvasDue: '', repeat: '', ends: '', updatedAt: T1, deleted: false
  });
  ({ tasks, task } = addItem(tasks, { title: 'Clean garage' }, 'life-2', T1));
  assert.equal(task.course, 'Personal', 'a list name is optional');
  assert.equal(task.due, NO_DATE);
  assert.equal(hasDate(task), false);
  assert.equal(hasDate(tasks[0]), true);
  assert.deepEqual(tasks.map(t => t.uid), ['life-1', 'life-2'], 'items without a date sort last');
  assert.throws(() => addItem(tasks, { title: '   ' }, 'x'), /name/);
  assert.throws(() => addItem(tasks, { title: 'x', due: 'not a date' }, 'x'), /date/);
  assert.equal(addItem([], { title: 'x'.repeat(500), list: 'y'.repeat(500) }, 'x').task.title.length, 200);

  const edited = editItem(tasks, 'life-2', { title: 'Clean the garage', list: 'Home', due: at(2026, 12, 6, 23, 59) }, T2);
  assert.deepEqual(edited.map(t => [t.uid, t.title, t.course, t.updatedAt]), [['life-2', 'Clean the garage', 'Home', T2], ['life-1', 'Pay rent', 'Bills', T1]]);
  assert.equal(editItem(tasks, 'life-1', { title: 'Pay rent', list: 'Bills', due: at(2026, 12, 8, 9) }, T2)[0].updatedAt, T1, 'saving without changes is not a change');
  const school = mergeImport(tasks, [{ uid: 'c1', title: 'Quiz', course: 'BIO', due: T1 }], T1).tasks;
  assert.equal(editItem(school, 'c1', { title: 'Hacked' }, T2).find(t => t.uid === 'c1').title, 'Quiz', 'Canvas assignments cannot be renamed here');
}

// --- Items without a date stay out of the way ------------------------------------
{
  const noon = at(2026, 12, 7, 12);
  const { tasks } = addItem([], { title: 'Someday' }, 'life-1', T1);
  const meta = {};
  assert.equal(isOverdue(tasks[0], meta, noon), false, 'never overdue');
  assert.deepEqual(buildWeekPlan(tasks, meta, 120, noon).days.flatMap(day => day.items), [], 'not scheduled into the week');
  updateMeta(meta, 'life-1', { completed: true }, T1);
  assert.equal(onTimeRate(tasks, meta).rate, null, 'neither on time nor late');
}

// --- Imported files and hand-made items do not interfere --------------------------
{
  let tasks = mergeImport([], [{ uid: 'c1', title: 'Quiz', course: 'BIO', due: T1 }], T1).tasks;
  tasks = addItem(tasks, { title: 'Pay rent', list: 'Bills' }, 'life-1', T1).tasks;
  assert.deepEqual(listCalendars(tasks).map(c => [c.id, c.total]), [[T1, 1]], 'only files appear under Calendars');
  // A hand-made item must survive removing "earlier imports", whose id is the empty string.
  const legacy = migrateState({ tasks: [{ uid: 'old', due: T1 }, { uid: 'life-9', due: T1, section: 'life', source: '' }] }).tasks;
  assert.equal(setCalendarDeleted(legacy, '', true, T2), 1);
  assert.deepEqual(legacy.map(t => [t.uid, t.deleted]), [['old', true], ['life-9', false]]);
}

// --- Estimates are learned separately for schoolwork and everyday items -----------
{
  const tasks = [], meta = {};
  for (const [uid, section, course] of [['a', 'canvas', 'MATH'], ['b', 'canvas', 'BIO'], ['c', 'canvas', 'ENG'], ['d', 'life', 'Home']]) {
    tasks.push({ uid, title: uid, course, section, due: T1, deleted: false });
    updateMeta(meta, uid, { completed: true, effort: 60, actual: 120 }, T1);
  }
  const factors = learnFactors(tasks, meta);
  assert.deepEqual(factors.sections, { canvas: 2 }, 'one record is too few to judge Life items');
  const open = (section, course) => ({ uid: 'open', title: 'x', course, section, due: T2 });
  assert.equal(expectedMinutes(open('canvas', 'HIST'), meta, factors), 120, 'schoolwork uses what schoolwork taught');
  assert.equal(expectedMinutes(open('life', 'Bills'), meta, factors), 60, 'paying a bill is not slowed down by essays');
}

// --- Sync carries the section, and never lets an old database mislabel a Life item ---
{
  const server = () => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-05T12:00:00.000Z'), hasSection = true;
    return {
      tables, upgrade() { hasSection = true; }, old() { hasSection = false; },
      api: {
        async pull(table, columns, after, limit) {
          if (!hasSection && columns.includes('section')) throw new ApiError('column tasks.section does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, column === 'section' ? row.section ?? 'canvas' : row[column]])));
        },
        async upsert(table, rows) {
          if (!hasSection && rows.some(row => 'section' in row)) throw new ApiError('column does not exist', 400);
          clock += 1000;
          for (const row of rows) {
            const old = tables[table].get(row.uid);
            if (old && Date.parse(row.updated_at) <= Date.parse(old.updated_at)) continue;
            tables[table].set(row.uid, { ...row, synced_at: new Date(clock).toISOString() });
          }
        }
      }
    };
  };
  const device = () => ({ state: emptyState(), sync: emptySyncState() });
  const fill = d => {
    d.state.tasks = mergeImport(d.state.tasks, [{ uid: 'c1', title: 'Quiz', course: 'BIO', due: '2026-12-10T17:00:00.000Z' }], T1).tasks;
    d.state.tasks = addItem(d.state.tasks, { title: 'Pay rent', list: 'Bills', due: '2026-12-08T17:00:00.000Z' }, 'life-1', T1).tasks;
    updateMeta(d.state.meta, 'life-1', { effort: 15 }, T1);
    updateMeta(d.state.meta, 'c1', { effort: 30 }, T1);
  };

  const current = server();
  const phone = device(), laptop = device();
  fill(phone);
  await runSync(phone.state, phone.sync, current.api);
  await runSync(laptop.state, laptop.sync, current.api);
  assert.deepEqual(laptop.state.tasks.map(t => [t.uid, t.section, t.course]), [['life-1', 'life', 'Bills'], ['c1', 'canvas', 'BIO']]);
  assert.deepEqual(await runSync(laptop.state, laptop.sync, current.api), { pulled: 0, pushed: 0 }, 'nothing to do the second time');

  const dated = server(); dated.old();
  const tablet = device(), desk = device();
  fill(tablet);
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.deepEqual([...dated.tables.tasks.keys()], ['c1'], 'schoolwork still syncs; the Life item waits on the device');
  assert.deepEqual([...dated.tables.task_meta.keys()], ['c1'], 'and so does what was recorded about it');
  await runSync(desk.state, desk.sync, dated.api);
  assert.deepEqual(desk.state.tasks.map(t => t.uid), ['c1']);
  assert.equal(tablet.state.tasks.find(t => t.uid === 'life-1').section, 'life', 'nothing is lost or relabelled on the device that made it');

  // Once the database is updated, the waiting item goes up correctly labelled.
  dated.upgrade();
  tablet.sync = normalizeSyncState(JSON.parse(JSON.stringify(tablet.sync))); // as after reopening the app
  desk.sync = normalizeSyncState(JSON.parse(JSON.stringify(desk.sync)));
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.deepEqual(desk.state.tasks.map(t => [t.uid, t.section]), [['life-1', 'life'], ['c1', 'canvas']]);
  assert.equal(desk.state.meta['life-1'].effort, 15);
}

// --- Feedback is sent as the signed-in person, and asks for nothing back -----------
{
  const data = new Map();
  const storage = { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const signIn = url.includes('grant_type=password');
    const json = signIn ? { access_token: 'h.e30.s', refresh_token: 'r', expires_in: 3600, user: { id: 'user-1', email: 'student@example.edu' } } : null;
    return { ok: true, status: signIn ? 200 : 201, text: async () => (json ? JSON.stringify(json) : '') };
  };
  const client = createClient({ url: 'https://abc.supabase.co', key: 'sb_publishable_test', fetch, storage });
  await client.signIn('student@example.edu', 'a long enough password');
  await client.insert('feedback', { rating: 4, kind: 'idea', message: 'Add shared lists', app_version: '0.8.0' });
  const sent = requests.at(-1);
  assert.equal(sent.url, 'https://abc.supabase.co/rest/v1/feedback');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers.Authorization, 'Bearer h.e30.s');
  assert.equal(sent.headers.Prefer, 'return=minimal', 'the app never reads feedback back');
  assert.deepEqual(sent.body, { rating: 4, kind: 'idea', message: 'Add shared lists', app_version: '0.8.0' }, 'no user id is sent; the database fills it in');
}

console.log('sections, hand-made items and feedback tests passed');
