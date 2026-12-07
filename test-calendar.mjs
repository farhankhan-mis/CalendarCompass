import assert from 'node:assert/strict';
import { addItem, dayKey, emptyState, monthGrid, setDeleted, updateMeta } from './planner.js';

const at = (y, m, d, h = 23, min = 59) => new Date(y, m - 1, d, h, min);
const state = emptyState();
const add = (uid, title, due, extra = {}) => { state.tasks = addItem(state.tasks, { title, due, ...extra }, uid, '2026-12-01T10:00:00.000Z').tasks; };
add('rent', 'Rent', at(2026, 12, 31), { repeat: 'monthly' });
add('gym', 'Gym', at(2026, 12, 2, 18, 0), { ends: at(2026, 12, 2, 19, 0), repeat: 'weekly' });
add('dentist', 'Dentist', at(2026, 12, 8, 15, 0), { ends: at(2026, 12, 8, 16, 0) });
add('laundry', 'Laundry', at(2026, 12, 8));
add('early', 'Early call', at(2026, 12, 8, 8, 0));
add('gone', 'Removed thing', at(2026, 12, 9));
add('someday', 'Someday');
add('nov', 'Late November', at(2026, 11, 30));
setDeleted(state.tasks, 'gone', true);
updateMeta(state.meta, 'laundry', { completed: true });
const NOW = +at(2026, 12, 7, 9, 0);

const grid = monthGrid(state.tasks, state.meta, 2026, 11, NOW);
const days = grid.weeks.flat();
const day = key => days.find(item => item.key === key);
const titles = key => day(key).items.map(item => `${item.task.title}${item.ghost ? '~' : ''}${item.done ? '✓' : ''}`);

// December 2026 starts on a Tuesday: five weeks, Monday 30 November to Sunday 3 January.
assert.deepEqual([grid.weeks.length, days[0].key, days.at(-1).key], [5, '2026-11-30', '2027-01-03']);
assert.ok(grid.weeks.every(week => week.length === 7 && week[0].date.getDay() === 1));
assert.deepEqual([day('2026-11-30').inMonth, day('2026-12-01').inMonth, day('2027-01-01').inMonth], [false, true, false]);
assert.deepEqual(days.filter(item => item.today).map(item => item.key), ['2026-12-07']);

// A day's things in time order; finished ones stay, marked done; removed and undated ones are absent.
assert.deepEqual(titles('2026-12-08'), ['Early call', 'Dentist', 'Laundry✓']);
assert.deepEqual(titles('2026-12-09'), ['Gym~']);
assert.deepEqual(titles('2026-11-30'), ['Late November']);
assert.ok(!days.some(item => item.items.some(entry => entry.task.uid === 'someday' || entry.task.uid === 'gone')));
const dentist = day('2026-12-08').items[1];
assert.equal(dentist.ends - dentist.when, 3600000);

// Something that repeats shows on each coming date, as a ghost that keeps its time and length.
assert.deepEqual(['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23', '2026-12-30'].map(titles), [['Gym'], ['Gym~'], ['Gym~'], ['Gym~'], ['Gym~']]);
const ghost = day('2026-12-16').items[0];
assert.deepEqual([new Date(ghost.when).getHours(), ghost.ends - ghost.when], [18, 3600000]);
assert.deepEqual(titles('2026-12-31'), ['Rent']);
// Once ticked, it stops throwing ghosts (the next one is saved as an item of its own).
const ticked = JSON.parse(JSON.stringify(state.meta));
updateMeta(ticked, 'gym', { completed: true });
assert.deepEqual(monthGrid(state.tasks, ticked, 2026, 11, NOW).weeks.flat().filter(item => item.items.some(entry => entry.task.uid === 'gym')).map(item => item.key), ['2026-12-02']);

// Later months: only ghosts, landing on the right days (the 31st becomes the last day of February).
const feb = monthGrid(state.tasks, state.meta, 2027, 1, NOW).weeks.flat();
assert.deepEqual(feb.filter(item => item.items.some(entry => entry.task.uid === 'rent')).map(item => item.key), ['2027-02-28']);
assert.equal(feb.filter(item => item.inMonth && item.items.some(entry => entry.task.uid === 'gym' && entry.ghost)).length, 4);
// Earlier months show what was there and no ghosts from later.
const oct = monthGrid(state.tasks, state.meta, 2026, 9, NOW).weeks.flat();
assert.equal(oct.reduce((sum, item) => sum + item.items.length, 0), 0);
// A month that needs six weeks, and month numbers that roll over the year.
assert.equal(monthGrid([], {}, 2027, 4, NOW).weeks.length, 6);
assert.equal(monthGrid([], {}, 2026, 12, NOW).weeks.flat().find(item => item.inMonth).key, '2027-01-01');
assert.equal(dayKey(at(2026, 3, 5, 0, 0)), '2026-03-05');

console.log('Calendar tests passed.');
