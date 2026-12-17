import assert from 'node:assert/strict';
import {
  DEFAULT_EFFORT, LEGACY_TIMESTAMP, STATE_VERSION, agenda, daysUntil, effortOf, isOverdue, listCalendars, setCalendarDeleted,
  mergeImport, migrateState, safeUrl, setDeleted, splitPastDue, staleImports, updateMeta, weekProgress
} from './planner.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const task = (uid, due, extra = {}) => ({ uid, title: uid, course: 'C', description: '', url: '', due: due.toISOString(), ...extra });

// --- Calendar-day counting -------------------------------------------------
const noon = at(2026, 12, 5, 12);
assert.equal(daysUntil(at(2026, 12, 5, 14), noon), 0, 'due in two hours is today');
assert.equal(daysUntil(at(2026, 12, 5, 23, 59), noon), 0, 'due tonight is today');
assert.equal(daysUntil(at(2026, 12, 6, 0, 1), noon), 1, 'just after midnight is tomorrow');
assert.equal(daysUntil(at(2026, 12, 6, 23, 59), noon), 1, 'late tomorrow is still tomorrow');
assert.equal(daysUntil(at(2026, 12, 5, 9), noon), 0, 'earlier today is day 0');
assert.equal(daysUntil(at(2026, 12, 4, 23), noon), -1, 'last night is one day ago');
assert.equal(daysUntil(at(2026, 3, 9, 9), at(2026, 3, 7, 20)), 2, 'daylight-saving change does not shift the count');

// --- Overdue ---------------------------------------------------
const meta = {};
const earlierToday = task('earlier', at(2026, 12, 5, 9));
const laterToday = task('later', at(2026, 12, 5, 18));
const nextWeek = task('week', at(2026, 12, 12, 18));
assert.equal(isOverdue(earlierToday, meta, noon), true);
assert.equal(isOverdue(laterToday, meta, noon), false);
updateMeta(meta, 'earlier', { completed: true }, 't1');
assert.equal(isOverdue(earlierToday, meta, noon), false, 'completed work is never overdue');

// --- The plan: every open task once, under when it is due -----------------------
{
  const wed = at(2026, 12, 9, 12), names = groups => groups.map(group => [group.kind, group.tasks.map(t => t.uid)]);
  const list = [
    task('someday', at(2026, 12, 9), { due: '9999-12-31T00:00:00.000Z' }), task('jan', at(2027, 1, 4)), task('mon', at(2026, 12, 14, 9)),
    task('sun', at(2026, 12, 13, 23, 59)), task('thu', at(2026, 12, 10, 0, 1)), task('tonight', at(2026, 12, 9, 23, 59)),
    task('morning', at(2026, 12, 9, 8)), task('old', at(2026, 12, 1)), task('big', at(2026, 12, 11)),
    task('meeting', at(2026, 12, 9, 11), { ends: at(2026, 12, 9, 13).toISOString() })
  ];
  const marks = {};
  updateMeta(marks, 'big', { effort: 1200 }, 't1'); // a long task still appears on one day only
  const plan = agenda(list, marks, wed);
  assert.deepEqual(names(plan), [['overdue', ['old', 'morning']], ['today', ['meeting', 'tonight']], ['tomorrow', ['thu']], ['week', ['big', 'sun']], ['nextweek', ['mon']], ['later', ['jan']], ['anytime', ['someday']]]);
  assert.equal(plan.flatMap(group => group.tasks).length, list.length, 'nothing is listed twice or lost');
  updateMeta(marks, 'sun', { pinned: true }, 't1');
  assert.deepEqual(agenda(list, marks, wed).find(group => group.kind === 'week').tasks.map(t => t.uid), ['sun', 'big'], 'important ones come first under their heading');
  assert.deepEqual(names(agenda([task('mon', at(2026, 12, 14, 9))], {}, at(2026, 12, 13, 20))), [['tomorrow', ['mon']]], 'on Sunday, Monday is tomorrow');
  assert.deepEqual(agenda([], {}, wed), []);
}

// --- Canvas work that was already past due is left out of an import ---------------
{
  const day = at(2026, 12, 17, 15), file = [
    { uid: 'sep', title: 'Week 1 quiz', course: 'BIO', due: at(2026, 9, 4, 23, 59).toISOString() },
    { uid: 'yesterday', title: 'Lab 9', course: 'BIO', due: at(2026, 12, 16, 23, 59).toISOString() },
    { uid: 'today', title: 'Lab 10', course: 'BIO', due: at(2026, 12, 17, 9).toISOString() },
    { uid: 'final', title: 'Final', course: 'BIO', due: at(2026, 12, 20, 9).toISOString() }
  ];
  const uids = list => list.map(item => item.uid);
  const first = splitPastDue(file, [], day);
  assert.deepEqual([uids(first.keep), uids(first.past)], [['today', 'final'], ['sep', 'yesterday']], 'due today still counts, even this morning');

  // The same file again a week later: what is tracked stays tracked, and the old work stays out.
  const imported = day.toISOString(), tracked = mergeImport([], first.keep, imported).tasks, later = at(2026, 12, 24, 9);
  const again = splitPastDue(file, tracked, later);
  assert.deepEqual([uids(again.keep), uids(again.past)], [['today', 'final'], ['sep', 'yesterday']]);
  assert.equal(isOverdue(tracked.find(t => t.uid === 'final'), {}, later), true, 'missed after the import is still overdue');
  assert.deepEqual(staleImports(tracked, {}), [], 'and is never offered for clearing');

  // Someone who imported everything before this rule gets the old ones offered for clearing, once.
  const all = mergeImport([], file, imported).tasks, done = {};
  updateMeta(done, 'sep', { completed: true }, imported);
  assert.deepEqual(uids(staleImports(all, {})), ['sep', 'yesterday']);
  assert.deepEqual(uids(staleImports(all, done)), ['yesterday'], 'finished work is left alone');
  assert.deepEqual(staleImports(all, {}, [imported]), [], 'a choice to keep them is remembered');
  assert.equal(weekProgress(all, {}, day).total, 4);
  for (const old of staleImports(all, {})) setDeleted(all, old.uid, true, later.toISOString());
  assert.equal(weekProgress(all, {}, day).total, 2, 'the compass counts only what is really left');
  assert.equal(mergeImport(all, splitPastDue(file, all, later).keep, later.toISOString()).added, 0, 'cleared work does not come back with the next file');
  const typed = [{ uid: 'life-1', title: 'Old chore', course: 'Home', section: 'life', due: at(2026, 9, 1).toISOString(), source: imported, deleted: false }];
  assert.deepEqual(staleImports(typed, {}), [], 'only Canvas work is ever offered');
  assert.deepEqual(staleImports(migrateState({ tasks: [file[0]] }).tasks, {}), [], 'imports from before dates were kept are not guessed at');
}

// --- Link safety ------------------------------------------------------------
assert.equal(safeUrl('https://canvas.example.edu/a?b=1'), 'https://canvas.example.edu/a?b=1');
assert.equal(safeUrl('javascript:alert(1)'), '');
assert.equal(safeUrl('data:text/html,<script>1</script>'), '');
assert.equal(safeUrl('not a url'), '');
assert.equal(safeUrl(undefined), '');

// --- Metadata timestamps ----------------------------------------------------
const m = {};
updateMeta(m, 'a', { completed: true }, '2026-12-05T10:00:00.000Z');
assert.deepEqual(m.a, { completed: true, effort: DEFAULT_EFFORT, notes: '', actual: null, completedAt: '2026-12-05T10:00:00.000Z', pinned: false, updatedAt: '2026-12-05T10:00:00.000Z' });
updateMeta(m, 'a', { actual: 45 }, '2026-12-05T10:30:00.000Z');
assert.equal(m.a.completedAt, '2026-12-05T10:00:00.000Z', 'recording the time taken does not move the finish time');
updateMeta(m, 'b', { completed: true, actual: 30 }, 't1');
updateMeta(m, 'b', { completed: false }, 't2');
assert.deepEqual([m.b.actual, m.b.completedAt], [null, null], 'reopening forgets the finish time and time taken');
updateMeta(m, 'a', { notes: 'hi' }, '2026-12-05T11:00:00.000Z');
assert.equal(m.a.completed, true, 'other fields are kept');
assert.equal(m.a.updatedAt, '2026-12-05T11:00:00.000Z');
assert.equal(effortOf(m, 'missing'), DEFAULT_EFFORT);

// --- Import merge -----------------------------------------------------------
const first = mergeImport([], [task('a', at(2026, 12, 10)), task('b', at(2026, 12, 8))], 'T1');
assert.deepEqual([first.added, first.updated], [2, 0]);
assert.deepEqual(first.tasks.map(t => t.uid), ['b', 'a'], 'sorted by due date');
assert.ok(first.tasks.every(t => t.updatedAt === 'T1' && t.deleted === false));

const second = mergeImport(first.tasks, [task('a', at(2026, 12, 10)), task('b', at(2026, 12, 9)), task('c', at(2026, 12, 20))], 'T2');
assert.deepEqual([second.added, second.updated], [1, 1]);
const byUid = Object.fromEntries(second.tasks.map(t => [t.uid, t]));
assert.equal(byUid.a.updatedAt, 'T1', 'unchanged task keeps its timestamp');
assert.equal(byUid.b.updatedAt, 'T2', 'changed task is re-stamped');

setDeleted(second.tasks, 'a', true, 'T3');
const third = mergeImport(second.tasks, [task('a', at(2026, 12, 10))], 'T4');
const a = third.tasks.find(t => t.uid === 'a');
assert.equal(a.deleted, true, 're-import does not bring back a removed task');
assert.equal(a.updatedAt, 'T3');
assert.equal(mergeImport([], [task('x', at(2026, 12, 1), { url: 'javascript:alert(1)' })], 'T').tasks[0].url, '', 'unsafe links are dropped on import');

// --- Migration from the version 1 saved format --------------------------------
const legacy = {
  tasks: [
    { uid: 'old', title: 'Essay', course: 'ENG', description: '', url: 'javascript:alert(1)', due: '2026-12-10T05:00:00.000Z' },
    { uid: 'broken', title: 'No date', due: 'nonsense' },
    null
  ],
  meta: { old: { completed: true, notes: 'draft' }, junk: 'nope' }
};
const migrated = migrateState(legacy);
assert.equal(migrated.version, STATE_VERSION);
assert.equal(migrated.tasks.length, 1, 'invalid records are dropped');
assert.deepEqual(migrated.tasks[0], {
  uid: 'old', title: 'Essay', course: 'ENG', description: '', url: '',
  due: '2026-12-10T05:00:00.000Z', section: 'canvas', source: '', canvasDue: '', repeat: '', ends: '', updatedAt: LEGACY_TIMESTAMP, deleted: false
});
assert.deepEqual(migrated.meta, { old: { completed: true, effort: DEFAULT_EFFORT, notes: 'draft', actual: null, completedAt: null, pinned: false, updatedAt: LEGACY_TIMESTAMP } });
assert.deepEqual(migrateState(migrated), migrated, 'migrating twice changes nothing');
for (const bad of [null, undefined, 'text', 42, {}, { tasks: 'x', meta: [] }]) {
  const state = migrateState(bad);
  assert.deepEqual([state.tasks, state.meta], [[], {}]);
}

// --- Calendars: imports can be listed, removed and restored ---------------------------
{
  const due = '2026-12-10T05:00:00.000Z';
  const file = (...uids) => uids.map(uid => ({ uid, title: uid, course: uid.startsWith('b') ? 'BIO 1' : 'ART 2', due }));
  let tasks = migrateState({ tasks: [{ uid: 'legacy', title: 'Old', course: 'ENG', due }] }).tasks;
  tasks = mergeImport(tasks, file('a1', 'a2'), '2026-12-01T10:00:00.000Z').tasks;
  const second = mergeImport(tasks, file('a2', 'b1'), '2026-12-02T10:00:00.000Z');
  tasks = second.tasks;
  assert.deepEqual([second.added, second.updated, second.stillRemoved], [1, 0, 0]);
  assert.equal(tasks.find(t => t.uid === 'a2').source, '2026-12-01T10:00:00.000Z', 'a task keeps the import that first brought it in');

  let list = listCalendars(tasks);
  assert.deepEqual(list.map(c => [c.id, c.total, c.active, c.removed]), [
    ['2026-12-02T10:00:00.000Z', 1, 1, false],
    ['2026-12-01T10:00:00.000Z', 2, 2, false],
    ['', 1, 1, false]
  ], 'newest first, untracked tasks last');
  assert.deepEqual(list[1].courses, ['ART 2']);
  assert.equal(list[2].addedAt, null);

  assert.equal(setCalendarDeleted(tasks, '2026-12-01T10:00:00.000Z', true, 'T9'), 2);
  assert.deepEqual(tasks.filter(t => t.deleted).map(t => [t.uid, t.updatedAt]), [['a1', 'T9'], ['a2', 'T9']]);
  assert.equal(listCalendars(tasks)[1].removed, true);
  assert.equal(setCalendarDeleted(tasks, '2026-12-01T10:00:00.000Z', true, 'T10'), 0, 'removing twice changes nothing');

  // Importing the same file again does not quietly bring a removed calendar back.
  const again = mergeImport(tasks, file('a1', 'a2'), '2026-12-03T10:00:00.000Z');
  assert.deepEqual([again.added, again.stillRemoved], [0, 2]);
  assert.equal(setCalendarDeleted(tasks, '2026-12-01T10:00:00.000Z', false, 'T11'), 2);
  assert.equal(listCalendars(tasks)[1].removed, false);
  assert.equal(setCalendarDeleted(tasks, '', true, 'T12'), 1, 'untracked tasks can be removed as a group');
}

console.log('Planner tests passed.');
