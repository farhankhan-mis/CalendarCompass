import assert from 'node:assert/strict';
import { addItem, addNextOccurrence, buildWeekPlan, changeDue, editItem, emptyState, eventMinutes, findClashes, isEvent, isOverdue, migrateState, updateMeta } from './planner.js';
import { parseQuickAdd } from './quickadd.js';
import { buildReminderCalendar } from './reminders.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError } from './supabase-client.js';

const at = (y, m, d, h = 23, min = 59) => new Date(y, m - 1, d, h, min);
const local = iso => { const d = new Date(iso); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };
const T = '2026-12-01T10:00:00.000Z';
let tasks = [];
const add = (uid, title, due, ends, extra = {}) => { tasks = addItem(tasks, { title, due, ends, ...extra }, uid, T).tasks; return tasks.find(t => t.uid === uid); };
const NOW = +at(2026, 12, 7, 8, 0); // Monday morning

// --- What an event is ---------------------------------------------------------------------
{
  const dentist = add('dentist', 'Dentist', at(2026, 12, 8, 15, 0), at(2026, 12, 8, 16, 0));
  assert.deepEqual([isEvent(dentist), eventMinutes(dentist), local(dentist.ends)], [true, 60, [2026, 12, 8, 16, 0]]);
  const chore = add('chore', 'Laundry', at(2026, 12, 8));
  assert.deepEqual([isEvent(chore), eventMinutes(chore), chore.ends], [false, 0, '']);
  assert.throws(() => addItem([], { title: 'x', due: at(2026, 12, 8, 15, 0), ends: at(2026, 12, 8, 15, 0) }, 'x'), /after the start/);
  assert.throws(() => addItem([], { title: 'x', ends: at(2026, 12, 8, 15, 0) }, 'x'), /date/);
  assert.throws(() => addItem([], { title: 'x', due: at(2026, 12, 8, 9, 0), ends: at(2026, 12, 10, 9, 0) }, 'x'), /one day/);
  assert.equal(migrateState({ tasks: [{ uid: 'c', due: at(2026, 12, 8, 9, 0), ends: at(2026, 12, 8, 10, 0) }] }).tasks[0].ends, '', 'Canvas work is never an event');
  assert.equal(migrateState({ tasks: [{ uid: 'l', section: 'life', due: at(2026, 12, 8, 9, 0), ends: at(2026, 12, 8, 8, 0) }] }).tasks[0].ends, '', 'an end before the start is dropped');

  // Moving an event keeps its length; the end can be changed or taken away.
  let moved = changeDue(tasks, 'dentist', at(2026, 12, 9, 10, 30));
  assert.deepEqual(local(moved.find(t => t.uid === 'dentist').ends), [2026, 12, 9, 11, 30]);
  moved = editItem(tasks, 'dentist', { title: 'Dentist', due: at(2026, 12, 10, 9, 0) });
  assert.deepEqual(local(moved.find(t => t.uid === 'dentist').ends), [2026, 12, 10, 10, 0], 'left out, the length is kept');
  moved = editItem(tasks, 'dentist', { title: 'Dentist', due: at(2026, 12, 8, 15, 0), ends: at(2026, 12, 8, 17, 0) });
  assert.equal(eventMinutes(moved.find(t => t.uid === 'dentist')), 120);
  moved = editItem(tasks, 'dentist', { title: 'Dentist', due: at(2026, 12, 8, 15, 0), ends: null });
  assert.equal(moved.find(t => t.uid === 'dentist').ends, '', 'back to an ordinary task');

  // Late only once it is over.
  assert.equal(isOverdue(dentist, {}, +at(2026, 12, 8, 15, 30)), false);
  assert.equal(isOverdue(dentist, {}, +at(2026, 12, 8, 16, 1)), true);

  // A repeating event comes round with the same length.
  const klass = add('class', 'Class', at(2026, 12, 7, 10, 0), at(2026, 12, 7, 11, 15), { repeat: 'weekly' });
  const meta = {}; updateMeta(meta, 'class', { completed: true });
  const { next } = addNextOccurrence(tasks, meta, 'class', at(2026, 12, 7, 12, 0).toISOString());
  assert.deepEqual([local(next.due), local(next.ends), eventMinutes(next)], [[2026, 12, 14, 10, 0], [2026, 12, 14, 11, 15], 75]);
}

// --- Clashes --------------------------------------------------------------------------------
{
  const names = found => found.map(clash => clash.task.title);
  const event = (due, ends, extra = {}) => addItem([], { title: 'New', due, ends, ...extra }, 'new', T).task;
  // tasks so far: Dentist Tue 3-4pm, Laundry (a task), Class Mon 10-11:15 weekly.
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2026, 12, 8, 15, 30), at(2026, 12, 8, 16, 30)))), ['Dentist']);
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2026, 12, 8, 16, 0), at(2026, 12, 8, 17, 0)))), [], 'back to back is not a clash');
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2026, 12, 8, 14, 0), at(2026, 12, 8, 18, 0)))), ['Dentist'], 'one inside the other');
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2026, 12, 8, 9, 0), at(2026, 12, 8, 23, 0)))), ['Dentist'], 'a task on the same day never clashes');

  // A weekly class is followed forward: an appointment eight Mondays away is still caught.
  const far = findClashes(tasks, {}, event(at(2027, 2, 1, 10, 30), at(2027, 2, 1, 11, 0)));
  assert.deepEqual([names(far), local(new Date(far[0].start).toISOString())], [['Class'], [2027, 2, 1, 10, 0]]);
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2027, 2, 2, 10, 30), at(2027, 2, 2, 11, 0)))), [], 'but not on a Tuesday');
  assert.deepEqual(names(findClashes(tasks, {}, event(at(2026, 11, 30, 10, 30), at(2026, 11, 30, 11, 0)))), [], 'nor before the class began');

  // A new repeating event is checked on its future rounds when it is being saved.
  const weekly = event(at(2026, 12, 1, 15, 0), at(2026, 12, 1, 16, 0), { repeat: 'weekly' });
  assert.deepEqual(names(findClashes(tasks, {}, weekly)), [], 'this week it is clear');
  assert.deepEqual(names(findClashes(tasks, {}, weekly, { ahead: true })), ['Dentist'], 'next Tuesday it is not');

  // Finished and removed events are out of the way; an event does not clash with itself or its next round.
  assert.deepEqual(names(findClashes(tasks, { dentist: { completed: true } }, event(at(2026, 12, 8, 15, 30), at(2026, 12, 8, 16, 30)))), []);
  const klass = tasks.find(t => t.uid === 'class');
  const withNext = [...tasks, { ...klass, uid: 'class~20261214', due: at(2026, 12, 14, 10, 0).toISOString(), ends: at(2026, 12, 14, 11, 15).toISOString() }];
  assert.deepEqual(names(findClashes(withNext, {}, klass, { ahead: true })), []);
  assert.deepEqual(findClashes(tasks, {}, tasks.find(t => t.uid === 'chore')), [], 'a task has nothing to clash with');
}

// --- Events in the week plan --------------------------------------------------------------
{
  let list = [];
  const put = (uid, title, due, ends) => { list = addItem(list, { title, due, ends }, uid, T).tasks; };
  put('dentist', 'Dentist', at(2026, 12, 8, 15, 0), at(2026, 12, 8, 16, 0));   // Tuesday, 1h
  put('shift', 'Shift', at(2026, 12, 9, 9, 0), at(2026, 12, 9, 17, 0));         // Wednesday, 8h
  put('essay', 'Essay', at(2026, 12, 9));                                        // task due Wednesday
  put('gone', 'Earlier today', at(2026, 12, 7, 6, 0), at(2026, 12, 7, 7, 0));   // already over
  const meta = {}; updateMeta(meta, 'essay', { effort: 240 });
  const plan = buildWeekPlan(list, meta, 120, NOW);
  const day = index => plan.days[index].items.map(item => [item.task.title, item.minutes, Boolean(item.event)]);
  assert.deepEqual(day(0), [['Essay', 120, false]], 'an event that is over is not planned');
  assert.deepEqual(day(1), [['Dentist', 60, true], ['Essay', 60, false]], 'the appointment leaves one hour for work');
  assert.deepEqual(day(2), [['Shift', 480, true]], 'a full shift fills the day');
  assert.deepEqual([plan.days[1].events, plan.days[2].events, plan.days[2].planned], [60, 480, 480]);
  assert.deepEqual(plan.atRisk.map(item => [item.task.title, item.shortBy]), [['Essay', 60]], 'the shift is not what is at risk; the essay squeezed by it is');
  assert.equal(buildWeekPlan(list.filter(t => t.uid !== 'essay'), meta, 120, NOW).overloaded, false, 'events alone never overload a week');
}

// --- Quick add: a time range makes an event ------------------------------------------------
{
  const read = text => { const r = parseQuickAdd(text, at(2026, 12, 9, 10, 0), ['Work']); return [r.title, r.due && local(r.due), r.ends && local(r.ends), r.repeat, r.list]; };
  assert.deepEqual(read('dentist tuesday 3pm-4pm'), ['Dentist', [2026, 12, 15, 15, 0], [2026, 12, 15, 16, 0], '', '']);
  assert.deepEqual(read('shift saturday 9am to 5pm #work'), ['Shift', [2026, 12, 12, 9, 0], [2026, 12, 12, 17, 0], '', 'Work']);
  assert.deepEqual(read('class every monday 10am-11:15am'), ['Class', [2026, 12, 14, 10, 0], [2026, 12, 14, 11, 15], 'weekly', '']);
  assert.deepEqual(read('lunch 11-1pm tomorrow'), ['Lunch', [2026, 12, 10, 11, 0], [2026, 12, 10, 13, 0], '', ''], 'the start is in the morning');
  assert.deepEqual(read('meeting 3 - 4:30 pm'), ['Meeting', [2026, 12, 9, 15, 0], [2026, 12, 9, 16, 30], '', '']);
  assert.deepEqual(read('night shift 10pm-2am on fri'), ['Night shift', [2026, 12, 11, 22, 0], [2026, 12, 12, 2, 0], '', ''], 'past midnight ends the next day');
  assert.deepEqual(read('sync 14:00-15:30 today'), ['Sync', [2026, 12, 9, 14, 0], [2026, 12, 9, 15, 30], '', '']);
  assert.deepEqual(read('pay rent friday 5pm'), ['Pay rent', [2026, 12, 11, 17, 0], null, '', ''], 'one time is still a task');
  assert.deepEqual(read('read pages 3-4 of the book'), ['Read pages 3-4 of the book', null, null, '', ''], 'numbers without am or pm are left alone');
}

// --- The phone calendar file ---------------------------------------------------------------
{
  const text = buildReminderCalendar(tasks.filter(t => t.uid === 'dentist' || t.uid === 'chore'), { now: new Date(NOW) });
  const stamp = date => date.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  assert.ok(text.includes(`DTSTART:${stamp(at(2026, 12, 8, 15, 0))}`) && text.includes(`DTEND:${stamp(at(2026, 12, 8, 16, 0))}`), 'an event keeps its real start and end');
  assert.ok(text.includes('SUMMARY:Dentist (Personal)') && text.includes('SUMMARY:Due: Laundry (Personal)'));
}

// --- Events sync, and wait for a database that cannot record them --------------------------
{
  const server = () => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-09T12:00:00.000Z'), full = true;
    const absent = { pinned: false, section: 'canvas', repeats: '' };
    return {
      old() { full = false; }, upgrade() { full = true; },
      api: {
        async pull(table, columns, after, limit) {
          if (!full && columns.includes('ends_at')) throw new ApiError('column tasks.ends_at does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? absent[column] ?? null])));
        },
        async upsert(table, rows) {
          if (!full && rows.some(row => 'ends_at' in row)) throw new ApiError('column does not exist', 400);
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
  const dentist = () => addItem([], { title: 'Dentist', due: at(2026, 12, 8, 15, 0), ends: at(2026, 12, 8, 16, 0), repeat: 'yearly' }, 'life-d', T).tasks;

  const current = server(), phone = device(), laptop = device();
  phone.state.tasks = dentist();
  await runSync(phone.state, phone.sync, current.api);
  await runSync(laptop.state, laptop.sync, current.api);
  assert.deepEqual([eventMinutes(laptop.state.tasks[0]), laptop.state.tasks[0].repeat], [60, 'yearly']);
  assert.deepEqual(await runSync(laptop.state, laptop.sync, current.api), { pulled: 0, pushed: 0 });
  assert.deepEqual(await runSync(phone.state, phone.sync, current.api), { pulled: 0, pushed: 0 });

  const dated = server(); dated.old();
  const tablet = device(), desk = device();
  tablet.state.tasks = dentist();
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.deepEqual([desk.state.tasks[0].title, desk.state.tasks[0].ends, desk.state.tasks[0].repeat], ['Dentist', '', 'yearly'], 'it travels as a task; newer columns the database does have still work');
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.equal(eventMinutes(tablet.state.tasks[0]), 60, 'and stays an event where it was made');
  dated.upgrade(); reopen(tablet); reopen(desk);
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.equal(eventMinutes(desk.state.tasks[0]), 60, 'once the database is updated the end time follows');
  assert.deepEqual(await runSync(tablet.state, tablet.sync, dated.api), { pulled: 0, pushed: 0 });
}

console.log('events, clashes, event planning, time ranges and event sync tests passed');
