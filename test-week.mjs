import assert from 'node:assert/strict';
import { NO_DATE, updateMeta, weekProgress, weekStart } from './planner.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h);
const iso = (...args) => at(...args).toISOString();
const task = (uid, due, extra = {}) => ({ uid, title: uid, course: 'X', section: 'canvas', due, deleted: false, ...extra });

// Wednesday 9 December 2026. The week runs Monday 7th to Sunday 13th.
const now = +at(2026, 12, 9);
assert.equal(weekStart(now), +new Date(2026, 11, 7), 'the week starts on Monday at midnight');
assert.equal(weekStart(+at(2026, 12, 7, 0)), +new Date(2026, 11, 7), 'Monday belongs to its own week');
assert.equal(weekStart(+at(2026, 12, 13, 23)), +new Date(2026, 11, 7), 'Sunday night still belongs to the week that began on Monday');

{
  const tasks = [
    task('mon', iso(2026, 12, 7)), task('fri', iso(2026, 12, 11)), task('sun', iso(2026, 12, 13, 23)),
    task('next', iso(2026, 12, 14, 1)), task('someday', NO_DATE), task('gone', iso(2026, 12, 10), { deleted: true })
  ];
  const meta = {};
  assert.deepEqual(weekProgress([], meta, now), { done: 0, total: 0, start: +new Date(2026, 11, 7), end: +new Date(2026, 11, 14) });
  assert.deepEqual([weekProgress(tasks, meta, now).done, weekProgress(tasks, meta, now).total], [0, 3], 'next week, undated and removed items are left out');
  updateMeta(meta, 'mon', { completed: true }, iso(2026, 12, 8));
  assert.equal(weekProgress(tasks, meta, now).done, 1);
  updateMeta(meta, 'mon', { completed: false }, iso(2026, 12, 9));
  assert.equal(weekProgress(tasks, meta, now).done, 0, 'undoing a tick takes the piece back out');
  // Finishing next week's work early or an undated item does not change this week.
  updateMeta(meta, 'next', { completed: true }, iso(2026, 12, 9));
  updateMeta(meta, 'someday', { completed: true }, iso(2026, 12, 9));
  assert.deepEqual([weekProgress(tasks, meta, now).done, weekProgress(tasks, meta, now).total], [0, 3]);
}

// Left over from before this week
{
  const tasks = [task('late', iso(2026, 12, 2)), task('old-done', iso(2026, 12, 1)), task('legacy', iso(2026, 11, 20)), task('fri', iso(2026, 12, 11))];
  const meta = {};
  updateMeta(meta, 'old-done', { completed: true }, iso(2026, 12, 1));
  meta.legacy = { completed: true, effort: 60, notes: '', updatedAt: iso(2026, 11, 20) }; // finished before finish times were recorded
  assert.deepEqual([weekProgress(tasks, meta, now).done, weekProgress(tasks, meta, now).total], [0, 2], 'open leftovers carry in; work finished in earlier weeks does not');
  updateMeta(meta, 'late', { completed: true }, iso(2026, 12, 9));
  assert.deepEqual([weekProgress(tasks, meta, now).done, weekProgress(tasks, meta, now).total], [1, 2], 'clearing a leftover this week counts as progress');
  const following = +at(2026, 12, 16);
  assert.deepEqual([weekProgress(tasks, meta, following).done, weekProgress(tasks, meta, following).total], [0, 1], 'a new week starts over; only what is still open carries in');
}

console.log('week progress tests passed');
