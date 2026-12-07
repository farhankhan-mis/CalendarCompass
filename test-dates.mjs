import assert from 'node:assert/strict';
import { addItem, changeDue, emptyState, learnFactors, expectedMinutes, mergeImport, migrateState, updateMeta } from './planner.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError } from './supabase-client.js';

const FRI = '2026-12-11T22:00:00.000Z', WED = '2026-12-09T22:00:00.000Z', MON = '2026-12-14T22:00:00.000Z';
const T1 = '2026-12-07T10:00:00.000Z', T2 = '2026-12-07T11:00:00.000Z', T3 = '2026-12-08T09:00:00.000Z';
const file = (due, title = 'Essay') => [{ uid: 'essay', title, course: 'ENG', due }, { uid: 'quiz', title: 'Quiz', course: 'BIO', due: '2026-12-10T22:00:00.000Z' }];
const find = (tasks, uid) => tasks.find(task => task.uid === uid);

// --- Moving a date by hand ----------------------------------------------------------
{
  let tasks = mergeImport([], file(FRI), T1).tasks;
  assert.equal(find(tasks, 'essay').canvasDue, '', 'nothing is marked as changed to begin with');
  tasks = changeDue(tasks, 'essay', WED, T2);
  assert.deepEqual([find(tasks, 'essay').due, find(tasks, 'essay').canvasDue, find(tasks, 'essay').updatedAt], [WED, FRI, T2], 'the date Canvas gave is remembered');
  assert.deepEqual(tasks.map(t => t.uid), ['essay', 'quiz'], 'the list is put back in date order');
  const again = changeDue(tasks, 'essay', MON, T3);
  assert.equal(find(again, 'essay').canvasDue, FRI, 'moving it twice still remembers the Canvas date, not the first change');
  const back = changeDue(again, 'essay', FRI, T3);
  assert.deepEqual([find(back, 'essay').due, find(back, 'essay').canvasDue], [FRI, ''], 'going back to the Canvas date clears the mark');
  assert.equal(find(changeDue(tasks, 'essay', WED, T3), 'essay').updatedAt, T2, 'saving the same date is not a change');
  assert.throws(() => changeDue(tasks, 'essay', 'not a date'), /date/);

  // Life items have no Canvas date to remember.
  let life = addItem([], { title: 'Pay rent', due: FRI }, 'life-1', T1).tasks;
  life = changeDue(life, 'life-1', MON, T2);
  assert.deepEqual([life[0].due, life[0].canvasDue], [MON, '']);
  assert.equal(migrateState({ tasks: [{ uid: 'x', due: FRI, section: 'life', canvasDue: WED }] }).tasks[0].canvasDue, '');
  assert.equal(migrateState({ tasks: [{ uid: 'x', due: WED, canvasDue: 'rubbish' }] }).tasks[0].canvasDue, '');
}

// --- Adding the Canvas file again -----------------------------------------------------
{
  let tasks = changeDue(mergeImport([], file(FRI), T1).tasks, 'essay', WED, T2);

  // Canvas has not changed: the person's date stays, and nothing counts as updated.
  let result = mergeImport(tasks, file(FRI), T3);
  assert.deepEqual([result.updated, result.moved], [0, []]);
  assert.deepEqual([find(result.tasks, 'essay').due, find(result.tasks, 'essay').canvasDue, find(result.tasks, 'essay').updatedAt], [WED, FRI, T2]);

  // Canvas changed something else: that comes in, the person's date still stays.
  result = mergeImport(tasks, file(FRI, 'Essay (final)'), T3);
  assert.deepEqual([find(result.tasks, 'essay').title, find(result.tasks, 'essay').due, find(result.tasks, 'essay').canvasDue, result.moved.length], ['Essay (final)', WED, FRI, 0]);

  // The instructor moved the deadline: the new official date takes over, and the app is told.
  result = mergeImport(tasks, file(MON), T3);
  assert.deepEqual([find(result.tasks, 'essay').due, find(result.tasks, 'essay').canvasDue], [MON, '']);
  assert.deepEqual(result.moved, [{ uid: 'essay', title: 'Essay', due: MON }]);
  assert.equal(result.updated, 1);

  // Moved to exactly the date the person had chosen: it simply stops being "changed".
  result = mergeImport(tasks, file(WED), T3);
  assert.deepEqual([find(result.tasks, 'essay').due, find(result.tasks, 'essay').canvasDue], [WED, '']);

  // An assignment nobody touched follows Canvas as it always did, without a "moved" notice.
  result = mergeImport(mergeImport([], file(FRI), T1).tasks, file(MON), T3);
  assert.deepEqual([find(result.tasks, 'essay').due, result.moved], [MON, []]);
}

// --- A time typed in later teaches the planner the same as the pop-up question --------
{
  const tasks = [], meta = {};
  for (const uid of ['a', 'b']) {
    tasks.push({ uid, title: uid, course: 'MATH', section: 'canvas', due: FRI, deleted: false });
    updateMeta(meta, uid, { completed: true, effort: 60 }, T1);
  }
  assert.deepEqual(learnFactors(tasks, meta).courses, {}, 'nothing to learn from until a time is recorded');
  updateMeta(meta, 'a', { actual: 120 }, T2);
  updateMeta(meta, 'b', { actual: 120 }, T2);
  assert.equal(learnFactors(tasks, meta).courses.MATH, 2);
  assert.equal(expectedMinutes({ uid: 'new', course: 'MATH', section: 'canvas', due: MON }, meta, learnFactors(tasks, meta)), 120);
  updateMeta(meta, 'a', { actual: 60 }, T3); // corrected afterwards
  updateMeta(meta, 'b', { actual: 60 }, T3);
  assert.equal(learnFactors(tasks, meta).courses.MATH ?? 1, 1, 'a correction replaces what was learned');
}

// --- Changed dates sync, and wait safely for a database that cannot record them --------
{
  const server = () => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-09T12:00:00.000Z'), full = true;
    return {
      tables, upgrade() { full = true; }, old() { full = false; },
      api: {
        async pull(table, columns, after, limit) {
          if (!full && columns.includes('canvas_due')) throw new ApiError('column tasks.canvas_due does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? (column === 'pinned' ? false : column === 'section' ? 'canvas' : null)])));
        },
        async upsert(table, rows) {
          if (!full && rows.some(row => 'canvas_due' in row)) throw new ApiError('column does not exist', 400);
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
  const reopen = d => { d.sync = normalizeSyncState(JSON.parse(JSON.stringify(d.sync))); };

  const current = server();
  const phone = device(), laptop = device();
  phone.state.tasks = changeDue(mergeImport([], file(FRI), T1).tasks, 'essay', WED, T2);
  await runSync(phone.state, phone.sync, current.api);
  await runSync(laptop.state, laptop.sync, current.api);
  assert.deepEqual([find(laptop.state.tasks, 'essay').due, find(laptop.state.tasks, 'essay').canvasDue], [WED, FRI], 'the laptop knows the date was changed');
  assert.equal(find(mergeImport(laptop.state.tasks, file(FRI), T3).tasks, 'essay').due, WED, 'so a Canvas file added on the laptop does not undo it');
  assert.deepEqual(await runSync(laptop.state, laptop.sync, current.api), { pulled: 0, pushed: 0 }, 'nothing to do the second time');
  assert.deepEqual(await runSync(phone.state, phone.sync, current.api), { pulled: 0, pushed: 0 });

  const dated = server(); dated.old();
  const tablet = device(), desk = device();
  tablet.state.tasks = changeDue(mergeImport([], file(FRI), T1).tasks, 'essay', WED, T2);
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.deepEqual([find(desk.state.tasks, 'essay').due, find(desk.state.tasks, 'essay').canvasDue], [WED, ''], 'the new date still travels; only the mark waits');
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.equal(find(tablet.state.tasks, 'essay').canvasDue, FRI, 'and the mark is not wiped on the device that made it');

  dated.upgrade(); reopen(tablet); reopen(desk);
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.equal(find(desk.state.tasks, 'essay').canvasDue, FRI, 'once the database is updated the mark follows');
  assert.deepEqual(await runSync(tablet.state, tablet.sync, dated.api), { pulled: 0, pushed: 0 }, 'and then it settles');
}

console.log('changed dates, re-import, recorded times and date sync tests passed');
