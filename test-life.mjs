import assert from 'node:assert/strict';
import { addItem, addNextOccurrence, changeDue, dropNextOccurrence, editItem, emptyState, listLists, migrateState, nextDue, removeList, renameList, repeatKind, updateMeta } from './planner.js';
import { parseQuickAdd, repeatWords } from './quickadd.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError } from './supabase-client.js';

const at = (y, m, d, h = 23, min = 59) => new Date(y, m - 1, d, h, min);
const local = date => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];
const item = (fields, uid = 'life-1', now = '2026-12-01T10:00:00.000Z') => addItem([], fields, uid, now).tasks;

// --- When a repeating item comes round next ------------------------------------------
{
  const next = (repeat, due, now) => local(nextDue(item({ title: 'x', due, repeat })[0], +now));
  assert.deepEqual(next('daily', at(2026, 12, 7, 9, 0), at(2026, 12, 7, 10, 0)), [2026, 12, 8, 9, 0]);
  assert.deepEqual(next('daily', at(2026, 12, 7, 9, 0), at(2026, 12, 7, 8, 0)), [2026, 12, 8, 9, 0], 'ticked early: still the day after its own date');
  assert.deepEqual(next('daily', at(2026, 12, 1, 9, 0), at(2026, 12, 7, 8, 0)), [2026, 12, 7, 9, 0], 'missed for days: one tick catches up');
  assert.deepEqual(next('weekly', at(2026, 12, 4), at(2026, 12, 5, 12, 0)), [2026, 12, 11, 23, 59]);
  assert.deepEqual(next('biweekly', at(2026, 12, 4), at(2026, 12, 4, 12, 0)), [2026, 12, 18, 23, 59]);
  assert.deepEqual(next('monthly', at(2026, 12, 1), at(2026, 12, 5, 12, 0)), [2027, 1, 1, 23, 59], 'rent paid late is still due on the 1st');
  assert.deepEqual(next('yearly', at(2026, 3, 14), at(2026, 12, 5)), [2027, 3, 14, 23, 59]);
  assert.equal(nextDue(item({ title: 'x', due: at(2026, 12, 1) })[0]), null);

  // The 31st stays the 31st after a short month.
  let tasks = item({ title: 'Statement', due: at(2027, 1, 31), repeat: 'monthly' });
  assert.equal(tasks[0].repeat, 'monthly:31');
  assert.equal(repeatKind(tasks[0]), 'monthly');
  const feb = nextDue(tasks[0], +at(2027, 1, 31, 12, 0));
  assert.deepEqual(local(feb), [2027, 2, 28, 23, 59]);
  assert.deepEqual(local(nextDue({ ...tasks[0], due: feb.toISOString() }, +feb)), [2027, 3, 31, 23, 59]);
  assert.equal(item({ title: 'x', due: at(2026, 12, 15), repeat: 'monthly' })[0].repeat, 'monthly');

  assert.throws(() => item({ title: 'x', repeat: 'weekly' }), /date/, 'something that repeats needs a date');
  assert.equal(item({ title: 'x', due: at(2026, 12, 1), repeat: 'hourly' })[0].repeat, '');
  assert.equal(migrateState({ tasks: [{ uid: 'c', due: at(2026, 12, 1), repeat: 'weekly' }] }).tasks[0].repeat, '', 'Canvas work never repeats');
  assert.equal(migrateState({ tasks: [{ uid: 'l', due: at(2026, 12, 1), section: 'life', repeat: 'monthly:31' }] }).tasks[0].repeat, 'monthly:31');
  assert.equal(migrateState({ tasks: [{ uid: 'l', due: at(2026, 12, 1), section: 'life', repeat: 'x' }] }).tasks[0].repeat, '');
}

// --- Ticking a repeating item off, and taking the tick back ---------------------------
{
  const T1 = at(2026, 12, 2, 12, 0).toISOString(), T2 = at(2026, 12, 2, 13, 0).toISOString();
  let tasks = item({ title: 'Pay rent', list: 'Bills', due: at(2026, 12, 1), repeat: 'monthly' }, 'life-rent');
  const meta = {};
  updateMeta(meta, 'life-rent', { effort: 15, notes: 'Zelle', pinned: true }, T1);
  updateMeta(meta, 'life-rent', { completed: true }, T1);
  let result = addNextOccurrence(tasks, meta, 'life-rent', T1);
  tasks = result.tasks;
  assert.equal(tasks.length, 2);
  assert.deepEqual([result.next.title, result.next.course, result.next.repeat, local(new Date(result.next.due))], ['Pay rent', 'Bills', 'monthly', [2027, 1, 1, 23, 59]]);
  assert.deepEqual([meta[result.next.uid].effort, meta[result.next.uid].notes, meta[result.next.uid].pinned, meta[result.next.uid].completed], [15, 'Zelle', false, false], 'the estimate and notes carry over; the pin and the tick do not');
  assert.equal(addNextOccurrence(tasks, meta, 'life-rent', T2).tasks, tasks, 'a second device ticking it adds nothing more');

  // Put back: the January one goes; ticking again brings the same one back.
  const firstNext = result.next.uid;
  updateMeta(meta, 'life-rent', { completed: false }, T2);
  tasks = dropNextOccurrence(tasks, meta, 'life-rent', T2);
  assert.equal(tasks.find(t => t.uid === firstNext).deleted, true);
  updateMeta(meta, 'life-rent', { completed: true }, T2);
  result = addNextOccurrence(tasks, meta, 'life-rent', T2);
  tasks = result.tasks;
  assert.deepEqual([tasks.length, result.next.uid, result.next.deleted], [2, firstNext, false]);

  // The chain carries on from the new one, and an old tick taken back leaves finished work alone.
  updateMeta(meta, firstNext, { completed: true }, T2);
  result = addNextOccurrence(tasks, meta, firstNext, at(2027, 1, 1, 9, 0).toISOString());
  tasks = result.tasks;
  assert.deepEqual(local(new Date(result.next.due)), [2027, 2, 1, 23, 59]);
  assert.match(result.next.uid, /^life-rent~\d{8}$/, 'ids do not grow with each round');
  assert.equal(dropNextOccurrence(tasks, meta, 'life-rent', T2), tasks, 'January is finished, so February stays');

  // Things that do not repeat, removed items and Canvas work make nothing.
  const plain = item({ title: 'Once', due: at(2026, 12, 1) });
  assert.equal(addNextOccurrence(plain, {}, 'life-1').next, null);
  assert.equal(dropNextOccurrence(plain, {}, 'life-1'), plain);

  // Editing: the rhythm is kept unless it is given, and can be switched off.
  let edited = editItem(tasks, 'life-rent', { title: 'Pay the rent', list: 'Bills', due: at(2026, 12, 1) }, T2);
  assert.equal(edited.find(t => t.uid === 'life-rent').repeat, 'monthly');
  edited = editItem(edited, 'life-rent', { title: 'Pay the rent', list: 'Bills', due: at(2026, 12, 1), repeat: '' }, T2);
  assert.equal(edited.find(t => t.uid === 'life-rent').repeat, '');
  assert.throws(() => editItem(edited, 'life-rent', { title: 'x', repeat: 'daily' }), /date/);
  assert.equal(changeDue(item({ title: 'x', due: at(2026, 12, 15), repeat: 'monthly' }), 'life-1', at(2026, 12, 30))[0].repeat, 'monthly:30');
}

// --- Quick add --------------------------------------------------------------------------
{
  const NOW = at(2026, 12, 9, 10, 0); // a Wednesday
  const read = (text, lists = ['Bills', 'Car']) => { const r = parseQuickAdd(text, NOW, lists); return { ...r, due: r.due ? local(r.due) : null }; };
  assert.deepEqual(read('pay rent friday 5pm every month #bills 30m'), { title: 'Pay rent', list: 'Bills', due: [2026, 12, 11, 17, 0], ends: null, hasTime: true, repeat: 'monthly', minutes: 30 });
  assert.deepEqual(read('Call dentist'), { title: 'Call dentist', list: '', due: null, ends: null, hasTime: false, repeat: '', minutes: null });
  assert.deepEqual(read('call mom tomorrow').due, [2026, 12, 10, 23, 59]);
  assert.deepEqual(read('gym today at 6:30 pm for 1.5 hours'), { title: 'Gym', list: '', due: [2026, 12, 9, 18, 30], ends: null, hasTime: true, repeat: '', minutes: 90 });
  assert.deepEqual(read('oil change wednesday').due, [2026, 12, 9, 23, 59], 'today counts as the coming Wednesday');
  assert.deepEqual(read('oil change next wednesday #car').due, [2026, 12, 16, 23, 59]);
  assert.deepEqual(read('report next monday').due, [2026, 12, 14, 23, 59]);
  assert.deepEqual(read('trash every thursday 7am'), { title: 'Trash', list: '', due: [2026, 12, 10, 7, 0], ends: null, hasTime: true, repeat: 'weekly', minutes: null });
  assert.deepEqual(read('renew passport jan 5').due, [2027, 1, 5, 23, 59], 'a day already gone this year means next year');
  assert.deepEqual(read('party Dec 20th 8pm').due, [2026, 12, 20, 20, 0]);
  assert.deepEqual(read('taxes 4/15').due, [2027, 4, 15, 23, 59]);
  assert.deepEqual(read('trip 3 March 2028').due, [2028, 3, 3, 23, 59]);
  assert.deepEqual(read('check in 3 days').due, [2026, 12, 12, 23, 59]);
  assert.deepEqual(read('vitamins daily 9am').due, [2026, 12, 10, 9, 0], 'today at 9 has gone, so it starts tomorrow');
  assert.deepEqual(read('vitamins daily noon').due, [2026, 12, 9, 12, 0]);
  assert.deepEqual([read('water plants every other week').repeat, read('water plants every other week').due], ['biweekly', [2026, 12, 9, 23, 59]]);
  assert.deepEqual([read('insurance yearly on june 1').repeat, read('insurance yearly on june 1').due], ['yearly', [2027, 6, 1, 23, 59]]);
  assert.equal(read('standup 17:05').due[3], 17);
  assert.equal(read('errand #new_list').list, 'New list');
  // Words that only look like dates stay in the name.
  assert.deepEqual([read('buy sun cream').title, read('buy sun cream').due], ['Buy sun cream', null]);
  assert.deepEqual([read('march to the store').title, read('march to the store').due], ['March to the store', null]);
  assert.deepEqual([read('read chapter 5').title, read('read chapter 5').due], ['Read chapter 5', null]);
  assert.deepEqual([read('feb 30 thing').title, read('feb 30 thing').due], ['Feb 30 thing', null]);
  assert.equal(read('due on sat').due[2], 12, 'a short day name counts after "on"');
  assert.equal(read('   ').title, '');
  assert.equal(read('#bills friday').title, '', 'nothing left to call it');
  assert.equal(repeatWords('biweekly'), 'every 2 weeks');
}

// --- Managing lists ---------------------------------------------------------------------
{
  const T = '2026-12-05T10:00:00.000Z';
  let tasks = [];
  for (const [uid, title, list] of [['a', 'Rent', 'Bills'], ['b', 'Power', 'Bills'], ['c', 'Oil', 'Car'], ['d', 'Mop', 'home']]) tasks = addItem(tasks, { title, list }, uid, '2026-12-01T10:00:00.000Z').tasks;
  tasks.find(t => t.uid === 'b').deleted = true;
  const meta = {}; updateMeta(meta, 'c', { completed: true });
  assert.deepEqual(listLists(tasks, meta), [{ name: 'Bills', total: 1, open: 1 }, { name: 'Car', total: 1, open: 0 }, { name: 'home', total: 1, open: 1 }]);

  let result = renameList(tasks, 'Bills', ' Money ', T);
  assert.deepEqual([result.name, result.moved, result.tasks.filter(t => t.course === 'Money').map(t => t.uid).sort(), result.tasks.find(t => t.uid === 'a').updatedAt], ['Money', 2, ['a', 'b'], T], 'removed items come along too');
  assert.equal(result.tasks.find(t => t.uid === 'c').updatedAt, '2026-12-01T10:00:00.000Z', 'other lists are untouched');
  result = renameList(tasks, 'Car', 'HOME', T);
  assert.deepEqual([result.name, result.tasks.find(t => t.uid === 'c').course], ['home', 'home'], 'naming an existing list merges, with its spelling');
  assert.equal(renameList(tasks, 'home', 'Home', T).name, 'Home', 'a list can change its own capitals');
  assert.equal(renameList(tasks, 'Car', 'Car', T).tasks, tasks);
  assert.throws(() => renameList(tasks, 'Car', '  '), /name/);

  assert.equal(removeList(tasks, 'Bills', T), 1);
  assert.deepEqual(listLists(tasks, meta).map(l => l.name), ['Car', 'home']);
}

// --- Repeats sync, and wait for a database that cannot record them ----------------------
{
  const server = () => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-09T12:00:00.000Z'), full = true;
    const absent = { pinned: false, section: 'canvas', repeats: '' };
    return {
      old() { full = false; }, upgrade() { full = true; },
      api: {
        async pull(table, columns, after, limit) {
          if (!full && columns.includes('repeats')) throw new ApiError('column tasks.repeats does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? absent[column] ?? null])));
        },
        async upsert(table, rows) {
          if (!full && rows.some(row => 'repeats' in row)) throw new ApiError('column does not exist', 400);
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
  const rent = () => item({ title: 'Pay rent', list: 'Bills', due: at(2027, 1, 31), repeat: 'monthly' }, 'life-rent');

  const current = server(), phone = device(), laptop = device();
  phone.state.tasks = rent();
  await runSync(phone.state, phone.sync, current.api);
  await runSync(laptop.state, laptop.sync, current.api);
  assert.equal(laptop.state.tasks[0].repeat, 'monthly:31');
  assert.deepEqual(await runSync(laptop.state, laptop.sync, current.api), { pulled: 0, pushed: 0 });
  assert.deepEqual(await runSync(phone.state, phone.sync, current.api), { pulled: 0, pushed: 0 });

  const dated = server(); dated.old();
  const tablet = device(), desk = device();
  tablet.state.tasks = rent();
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.deepEqual([desk.state.tasks[0].title, desk.state.tasks[0].repeat], ['Pay rent', ''], 'the item travels; its rhythm waits');
  await runSync(tablet.state, tablet.sync, dated.api);
  assert.equal(tablet.state.tasks[0].repeat, 'monthly:31', 'and is not lost where it was made');
  dated.upgrade(); reopen(tablet); reopen(desk);
  await runSync(tablet.state, tablet.sync, dated.api);
  await runSync(desk.state, desk.sync, dated.api);
  assert.equal(desk.state.tasks[0].repeat, 'monthly:31', 'once the database is updated the rhythm follows');
  assert.deepEqual(await runSync(tablet.state, tablet.sync, dated.api), { pulled: 0, pushed: 0 });
}

console.log('repeating items, quick add, list management and repeat sync tests passed');
