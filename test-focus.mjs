import assert from 'node:assert/strict';
import {
  NO_DATE, applyFocus, emptyState, finishedThisWeek, groupByWeek, isPinned, mergeImport, migrateState,
  picksProgress, updateMeta, weekProgress
} from './planner.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError } from './supabase-client.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h);
const iso = (...args) => at(...args).toISOString();
const task = (uid, course, due, extra = {}) => ({ uid, title: uid, course, section: 'canvas', due, deleted: false, ...extra });
// Wednesday 9 December 2026, noon. The week runs Monday 7th to Sunday 13th.
const now = +at(2026, 12, 9);

// --- Pins are part of what is saved about an item ---------------------------------
{
  const meta = {};
  updateMeta(meta, 'a', { pinned: true }, iso(2026, 12, 8));
  assert.equal(isPinned(meta, 'a'), true);
  assert.equal(isPinned(meta, 'missing'), false);
  updateMeta(meta, 'a', { completed: true }, iso(2026, 12, 9));
  assert.equal(isPinned(meta, 'a'), true, 'finishing something keeps it among your picks');
  assert.equal(migrateState({ tasks: [], meta: { old: { completed: false } } }).meta.old.pinned, false, 'data saved before pins existed opens unpinned');
  assert.equal(migrateState({ tasks: [], meta: { p: { pinned: true } } }).meta.p.pinned, true);
}

// --- Narrowing a plan: by class or list, by picks, or both ---------------------------
{
  const tasks = [task('m1', 'MIS 310', iso(2026, 12, 10)), task('m2', 'MIS 310', iso(2026, 12, 11)), task('e1', 'ENGH 302', iso(2026, 12, 12)), task('b1', 'BIOL 103', iso(2026, 12, 20))];
  const meta = {};
  updateMeta(meta, 'm2', { pinned: true });
  updateMeta(meta, 'e1', { pinned: true });
  const course = t => t.course;
  const ids = focus => applyFocus(tasks, meta, focus, course).map(t => t.uid);
  assert.deepEqual(ids({ groups: [], picks: false }), ['m1', 'm2', 'e1', 'b1'], 'nothing chosen shows everything');
  assert.deepEqual(ids(undefined), ['m1', 'm2', 'e1', 'b1']);
  assert.deepEqual(ids({ groups: ['MIS 310'], picks: false }), ['m1', 'm2']);
  assert.deepEqual(ids({ groups: ['MIS 310', 'BIOL 103'], picks: false }), ['m1', 'm2', 'b1'], 'several classes at once');
  assert.deepEqual(ids({ groups: [], picks: true }), ['m2', 'e1']);
  assert.deepEqual(ids({ groups: ['MIS 310'], picks: true }), ['m2'], 'both together: my picks within that class');

  // The compass keeps counting everything; the narrowed view has its own count.
  updateMeta(meta, 'm2', { completed: true }, iso(2026, 12, 9));
  const narrowed = weekProgress(applyFocus(tasks, meta, { groups: ['MIS 310'], picks: true }, course), meta, now);
  const everything = weekProgress(tasks, meta, now);
  assert.deepEqual([narrowed.done, narrowed.total, everything.done, everything.total], [1, 1, 1, 3]);
}

// --- Counting picks ---------------------------------------------------------------
{
  const tasks = [task('open', 'X', iso(2026, 12, 10)), task('done-now', 'X', iso(2026, 12, 8)), task('done-before', 'X', iso(2026, 12, 1)), task('gone', 'X', iso(2026, 12, 10), { deleted: true }), task('plain', 'X', iso(2026, 12, 10))];
  const meta = {};
  for (const uid of ['open', 'done-now', 'done-before', 'gone']) updateMeta(meta, uid, { pinned: true }, iso(2026, 11, 30));
  updateMeta(meta, 'done-now', { completed: true }, iso(2026, 12, 8));
  updateMeta(meta, 'done-before', { completed: true }, iso(2026, 12, 2));
  assert.deepEqual(picksProgress(tasks, meta, now), { done: 1, total: 2 }, 'picks finished in earlier weeks, and removed ones, drop out');
}

// --- Finished this week: where a wrong tick can be put back -------------------------
{
  const tasks = [task('a', 'X', iso(2026, 12, 10)), task('b', 'X', iso(2026, 12, 20)), task('c', 'X', iso(2026, 12, 1)), task('d', 'X', iso(2026, 12, 10)), task('e', 'X', iso(2026, 12, 10), { deleted: true })];
  const meta = {};
  updateMeta(meta, 'a', { completed: true }, iso(2026, 12, 8));
  updateMeta(meta, 'b', { completed: true }, iso(2026, 12, 9, 9)); // due later, but ticked this week
  updateMeta(meta, 'c', { completed: true }, iso(2026, 12, 4));
  updateMeta(meta, 'e', { completed: true }, iso(2026, 12, 9, 10));
  assert.deepEqual(finishedThisWeek(tasks, meta, now).map(t => t.uid), ['b', 'a'], 'most recent first; earlier weeks and removed items left out');
  updateMeta(meta, 'b', { completed: false }, iso(2026, 12, 9, 11));
  assert.deepEqual(finishedThisWeek(tasks, meta, now).map(t => t.uid), ['a'], 'putting one back takes it off the list');
}

// --- Headings on the list pages -----------------------------------------------------
{
  const tasks = [
    task('later2', 'X', iso(2026, 12, 23)), task('nodate', 'X', NO_DATE), task('thisweek', 'X', iso(2026, 12, 12)),
    task('late', 'X', iso(2026, 12, 3)), task('earlier-today', 'X', iso(2026, 12, 9, 8)), task('later1', 'X', iso(2026, 12, 14, 9)),
    task('sunday', 'X', iso(2026, 12, 13, 23)), task('finished', 'X', iso(2026, 12, 10)), task('later1b', 'X', iso(2026, 12, 20, 22))
  ];
  const meta = {};
  updateMeta(meta, 'finished', { completed: true }, iso(2026, 12, 9));
  const groups = groupByWeek(tasks, meta, now);
  assert.deepEqual(groups.map(g => [g.kind, g.tasks.map(t => t.uid)]), [
    ['overdue', ['late', 'earlier-today']],
    ['week', ['thisweek', 'sunday']],
    ['later', ['later1', 'later1b']],
    ['later', ['later2']],
    ['nodate', ['nodate']],
    ['done', ['finished']]
  ]);
  assert.deepEqual([groups[1].start, groups[1].end], [+new Date(2026, 11, 7), +new Date(2026, 11, 14)], 'this week matches the week the compass counts');
  assert.deepEqual([groups[2].start, groups[2].end], [+new Date(2026, 11, 14), +new Date(2026, 11, 21)]);
  assert.deepEqual(groupByWeek([], meta, now), [], 'empty headings are left out');
}

// --- Pins sync, and wait safely for a database that cannot hold them yet -------------
{
  const server = () => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-09T12:00:00.000Z'), hasPins = true;
    return {
      tables, upgrade() { hasPins = true; }, old() { hasPins = false; },
      api: {
        async pull(table, columns, after, limit) {
          if (!hasPins && columns.includes('pinned')) throw new ApiError('column task_meta.pinned does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, column === 'pinned' ? row.pinned ?? false : row[column]])));
        },
        async upsert(table, rows) {
          if (!hasPins && rows.some(row => 'pinned' in row)) throw new ApiError('column does not exist', 400);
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
  const T1 = '2026-12-09T10:00:00.000Z';
  const fill = d => {
    d.state.tasks = mergeImport(d.state.tasks, [{ uid: 'c1', title: 'Quiz', course: 'BIO', due: '2026-12-10T17:00:00.000Z' }, { uid: 'c2', title: 'Essay', course: 'ENG', due: '2026-12-11T17:00:00.000Z' }], T1).tasks;
    updateMeta(d.state.meta, 'c1', { pinned: true, effort: 30 }, T1);
    updateMeta(d.state.meta, 'c2', { effort: 45 }, T1);
  };
  const reopen = d => { d.sync = normalizeSyncState(JSON.parse(JSON.stringify(d.sync))); };

  const current = server();
  const phone = device(), laptop = device();
  fill(phone);
  await runSync(phone.state, phone.sync, current.api);
  await runSync(laptop.state, laptop.sync, current.api);
  assert.equal(laptop.state.meta.c1.pinned, true, 'a pin made on the phone shows on the laptop');
  assert.equal(laptop.state.meta.c2.pinned, false);
  assert.deepEqual(await runSync(laptop.state, laptop.sync, current.api), { pulled: 0, pushed: 0 }, 'nothing to do the second time');
  assert.deepEqual(await runSync(phone.state, phone.sync, current.api), { pulled: 0, pushed: 0 });

  const dated = server(); dated.old();
  const tablet = device(), desk = device();
  fill(tablet);
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.equal(dated.tables.task_meta.get('c1').effort, 30, 'everything else about a pinned item still syncs');
  assert.equal('pinned' in dated.tables.task_meta.get('c1'), false);
  await runSync(desk.state, desk.sync, dated.api);
  assert.equal(desk.state.meta.c1.pinned, false, 'the pin stays on the device that made it');
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.equal(tablet.state.meta.c1.pinned, true, 'and is not wiped there by syncing');

  dated.upgrade(); reopen(tablet); reopen(desk);
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.equal(dated.tables.task_meta.get('c1').pinned, true, 'once the database is updated the waiting pin goes up');
  assert.equal(desk.state.meta.c1.pinned, true);
  assert.deepEqual(await runSync(tablet.state, tablet.sync, dated.api), { pulled: 0, pushed: 0 }, 'and then it settles');
}

console.log('pins, focus, week headings and pin sync tests passed');
