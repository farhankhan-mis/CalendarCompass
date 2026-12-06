import assert from 'node:assert/strict';
import { buildWeekPlan, emptyState, expectedMinutes, learnFactors, mergeImport, updateMeta } from './planner.js';
import { courseTime, estimateAccuracy, finished, onTimeRate, streak, weeklyCompletions } from './insights.js';
import { buildReminderCalendar, leadMinutes } from './reminders.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { ApiError } from './supabase-client.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const task = (uid, due, course = 'BIO 1', extra = {}) => ({ uid, title: `Task ${uid}`, course, description: '', url: '', due: due.toISOString(), ...extra });
const finish = (meta, uid, when, effort, actual) => updateMeta(meta, uid, { completed: true, effort, ...(actual ? { actual } : {}) }, when.toISOString());

// --- Learning from recorded times -------------------------------------------
{
  const tasks = ['a', 'b', 'c'].map(uid => task(uid, at(2026, 12, 1), 'MATH 2')).concat(task('d', at(2026, 12, 1), 'ART 1'));
  const meta = {};
  assert.deepEqual(learnFactors(tasks, meta), { overall: 1, courses: {}, sections: {}, samples: 0 }, 'nothing recorded means no adjustment');
  finish(meta, 'a', at(2026, 11, 30), 60, 90);   // 1.5x
  assert.deepEqual(learnFactors(tasks, meta).courses, {}, 'one sample is not enough to judge a course');
  finish(meta, 'b', at(2026, 11, 30), 60, 120);  // 2x
  finish(meta, 'c', at(2026, 11, 30), 60, 600);  // 10x: an outlier
  finish(meta, 'd', at(2026, 11, 30), 60);       // no time recorded: ignored
  const learned = learnFactors(tasks, meta);
  assert.equal(learned.samples, 3);
  assert.equal(learned.courses['MATH 2'], 2, 'the median ignores the outlier');
  assert.equal(learned.overall, 2);
  assert.equal(learned.courses['ART 1'], undefined);

  const open = task('e', at(2026, 12, 9), 'MATH 2'), other = task('f', at(2026, 12, 9), 'ART 1');
  updateMeta(meta, 'e', { effort: 45 });
  assert.equal(expectedMinutes(open, meta, learned), 90, 'a course factor scales the estimate');
  assert.equal(expectedMinutes(other, meta, learned), 120, 'other courses fall back to the overall factor');
  assert.equal(expectedMinutes(open, meta), 45, 'without factors the estimate is used as is');

  finish(meta, 'a', at(2026, 11, 30), 60, 6000);
  finish(meta, 'b', at(2026, 11, 30), 60, 6000);
  assert.equal(learnFactors(tasks, meta).courses['MATH 2'], 2.5, 'factors are kept within sensible bounds');
  tasks[0].deleted = true; tasks[1].deleted = true;
  assert.equal(learnFactors(tasks, meta).samples, 1, 'removed tasks do not count');
}

// --- Week plan --------------------------------------------------------------
{
  const noon = at(2026, 12, 7, 12); // a Monday
  const meta = {};
  const essay = task('essay', at(2026, 12, 9, 17));   // Wednesday, 3 hours
  const quiz = task('quiz', at(2026, 12, 8, 9));      // Tuesday, 1 hour
  const far = task('far', at(2026, 12, 30, 9));       // beyond the two-week look-ahead
  updateMeta(meta, 'essay', { effort: 180 });
  const plan = buildWeekPlan([essay, quiz, far], meta, 120, noon);
  assert.equal(plan.days.length, 7);
  assert.equal(plan.capacity, 840);
  assert.equal(plan.needed, 240);
  assert.equal(plan.overloaded, false);
  const shape = plan.days.map(day => day.items.map(item => [item.task.uid, item.minutes]));
  assert.deepEqual(shape.slice(0, 3), [[['quiz', 60], ['essay', 60]], [['essay', 120]], []], 'earliest deadline first, big work is spread over the days before it is due');
  assert.ok(plan.days.every(day => day.planned <= day.capacity), 'no day is over its limit');
  assert.ok(plan.days.flatMap(day => day.items).every(item => !item.late));

  // More work than time: the shortfall is reported and still scheduled, marked late.
  const big = task('big', at(2026, 12, 8, 17));
  updateMeta(meta, 'big', { effort: 300 });
  const tight = buildWeekPlan([big], meta, 60, noon);
  assert.equal(tight.overloaded, true);
  assert.deepEqual(tight.atRisk.map(item => [item.task.uid, item.shortBy]), [['big', 180]]);
  assert.deepEqual(tight.days.slice(0, 5).map(day => day.items.map(item => item.late)), [[false], [false], [true], [true], [true]]);

  // Already overdue work goes first and is marked late, but is not counted as "at risk".
  const old = task('old', at(2026, 12, 5, 9));
  const late = buildWeekPlan([old, quiz], meta, 120, noon);
  assert.deepEqual(late.days[0].items.map(item => [item.task.uid, item.late]), [['old', true], ['quiz', false]]);
  assert.equal(late.overloaded, false);

  // A big task due early next week starts this week.
  const next = task('next', at(2026, 12, 15, 9));
  updateMeta(meta, 'next', { effort: 240 });
  const ahead = buildWeekPlan([next], meta, 30, noon);
  assert.equal(ahead.days.reduce((sum, day) => sum + day.planned, 0), 210, 'work is pulled forward into this week');
  assert.deepEqual(buildWeekPlan([], meta, 120, noon).days.map(day => day.items.length), [0, 0, 0, 0, 0, 0, 0]);
}

// --- Insights ---------------------------------------------------------------
{
  const now = at(2026, 12, 9, 15); // Wednesday
  const tasks = [
    task('a', at(2026, 12, 8, 17)), task('b', at(2026, 12, 8, 17)), task('c', at(2026, 12, 1, 17), 'MATH 2'),
    task('d', at(2026, 12, 20, 17), 'MATH 2'), task('gone', at(2026, 12, 1, 17), 'BIO 1', { deleted: true })
  ];
  const meta = {};
  finish(meta, 'a', at(2026, 12, 8, 10), 60, 90);    // on time, yesterday
  finish(meta, 'b', at(2026, 12, 9, 9), 30, 30);     // late, today
  finish(meta, 'c', at(2026, 11, 30, 20), 120);      // on time, last week
  finish(meta, 'gone', at(2026, 12, 9, 9), 60, 60);  // removed: ignored everywhere
  updateMeta(meta, 'd', { effort: 45 });

  assert.deepEqual(finished(tasks, meta).map(item => item.task.uid), ['a', 'b', 'c']);
  const weeks = weeklyCompletions(tasks, meta, now, 3);
  assert.deepEqual(weeks.map(week => week.count), [0, 1, 2]);
  assert.equal(new Date(weeks[2].start).getDay(), 1, 'weeks start on Monday');
  assert.deepEqual(onTimeRate(tasks, meta), { onTime: 2, late: 1, rate: 2 / 3 });
  assert.equal(onTimeRate([], {}).rate, null);
  assert.equal(streak(tasks, meta, now), 2, 'today and yesterday');
  assert.equal(streak(tasks, meta, at(2026, 12, 10, 8)), 2, 'a streak survives until the end of the next day');
  assert.equal(streak(tasks, meta, at(2026, 12, 11, 8)), 0);
  assert.deepEqual(courseTime(tasks, meta), [
    { course: 'MATH 2', doneMinutes: 120, openMinutes: 45, done: 1, total: 2 },
    { course: 'BIO 1', doneMinutes: 120, openMinutes: 0, done: 2, total: 2 }
  ], 'recorded time is used where known, the estimate otherwise');
  assert.deepEqual(estimateAccuracy(tasks, meta), [{ course: 'BIO 1', estimate: 90, actual: 120, samples: 2, ratio: 120 / 90 }]);

  // Records from before finish times were kept fall back to the last change, or are left out.
  const legacy = { a: { completed: true, effort: 60, notes: '', updatedAt: new Date(0).toISOString() } };
  assert.equal(finished(tasks, legacy)[0].at, null);
  assert.equal(onTimeRate(tasks, legacy).rate, null);
}

// --- Reminder calendar ------------------------------------------------------
{
  const due = at(2026, 12, 10, 23, 59);
  assert.equal(leadMinutes(due, 'hours'), 120);
  assert.equal(leadMinutes(due, 'day'), 1440);
  assert.equal(leadMinutes(due, 'evening'), 29 * 60 + 59, '6 PM the evening before');
  assert.equal(leadMinutes(at(2026, 12, 10, 8), 'evening'), 14 * 60);

  const tricky = task('uid-1', due, 'BIO 1', { title: 'Lab; part 2, "final"' + String.fromCharCode(92) + ' notes', url: 'https://canvas.example.edu/x' });
  const long = task('uid-2', due, 'HIST 3', { title: 'A very long assignment title that certainly runs past the seventy five character line limit' });
  const text = buildReminderCalendar([tricky, long, task('bad', due, 'X', { due: 'nonsense' })], { lead: 'hours', now: at(2026, 12, 1) });
  const lines = text.split('\r\n');
  assert.equal(lines[0], 'BEGIN:VCALENDAR');
  assert.equal(lines.at(-2), 'END:VCALENDAR');
  assert.equal(text.split('BEGIN:VEVENT').length - 1, 2, 'a task without a valid date is skipped');
  assert.ok(lines.every(line => line.length <= 75), 'long lines are folded');
  assert.ok(text.includes('UID:uid-1@canvas-compass'), 'ids are stable so re-adding updates instead of duplicating');
  const bs = String.fromCharCode(92);
  assert.ok(text.includes(`SUMMARY:Due: Lab${bs}; part 2${bs}, "final"${bs}${bs} notes (BIO 1)`), 'special characters are escaped');
  assert.ok(text.includes('TRIGGER:-PT90M'), 'the alert fires two hours before the deadline');
  assert.ok(text.includes('URL:https://canvas.example.edu/x'));
  assert.ok(text.includes(`DTEND:${due.toISOString().split('-').join('').split(':').join('').slice(0, 15)}Z`));
  const unfolded = text.split('\r\n ').join('');
  assert.ok(unfolded.includes('A very long assignment title that certainly runs past the seventy five character line limit (HIST 3)'));
}

// --- Time tracking syncs, and sync survives a database without the new columns ---
{
  const server = (() => {
    const tables = { tasks: new Map(), task_meta: new Map() };
    let clock = Date.parse('2026-12-05T12:00:00.000Z'), strict = false, seen = [];
    return {
      tables, seen, old() { strict = true; },
      api: {
        async pull(table, columns, after, limit) {
          if (strict && columns.includes('actual_minutes')) throw new ApiError('column task_meta.actual_minutes does not exist', 400);
          return [...tables[table].values()]
            .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
            .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
            .slice(0, limit)
            .map(row => Object.fromEntries(columns.map(column => [column, row[column]])));
        },
        async upsert(table, rows) {
          if (table === 'task_meta') seen.push(...rows);
          if (strict && rows.some(row => 'actual_minutes' in row || 'completed_at' in row)) throw new ApiError('column does not exist', 400);
          clock += 1000;
          for (const row of rows) {
            const old = tables[table].get(row.uid);
            if (old && Date.parse(row.updated_at) <= Date.parse(old.updated_at)) continue;
            tables[table].set(row.uid, { ...row, synced_at: new Date(clock).toISOString() });
          }
        }
      }
    };
  });
  const device = () => ({ state: emptyState(), sync: emptySyncState() });
  const item = { uid: 'a', title: 'Task a', course: 'BIO 1', description: '', url: '', due: '2026-12-10T17:00:00.000Z' };

  const full = server();
  const phone = device(), laptop = device();
  phone.state.tasks = mergeImport(phone.state.tasks, [item], '2026-12-05T10:00:00.000Z').tasks;
  updateMeta(phone.state.meta, 'a', { completed: true, actual: 75 }, '2026-12-05T10:05:00.000Z');
  await runSync(phone.state, phone.sync, full.api);
  await runSync(laptop.state, laptop.sync, full.api);
  assert.equal(full.tables.task_meta.get('a').actual_minutes, 75);
  assert.deepEqual([laptop.state.meta.a.actual, laptop.state.meta.a.completedAt], [75, '2026-12-05T10:05:00.000Z'], 'time taken and finish time reach the other device');

  const legacy = server(); legacy.old();
  const tablet = device(), desk = device();
  tablet.state.tasks = mergeImport(tablet.state.tasks, [item], '2026-12-05T10:00:00.000Z').tasks;
  updateMeta(tablet.state.meta, 'a', { completed: true, actual: 40 }, '2026-12-05T10:05:00.000Z');
  await runSync(tablet.state, tablet.sync, legacy.api);
  assert.equal(legacy.tables.task_meta.get('a').completed, true, 'the tick still syncs to a database that lacks the new columns');
  assert.equal('actual_minutes' in legacy.tables.task_meta.get('a'), false);
  await runSync(desk.state, desk.sync, legacy.api);
  assert.equal(desk.state.meta.a.completed, true);
  await runSync(tablet.state, tablet.sync, legacy.api);
  assert.equal(tablet.state.meta.a.actual, 40, 'a pull without the columns does not erase what this device recorded');
  assert.equal(normalizeSyncState(JSON.parse(JSON.stringify(tablet.sync))).basicMeta, undefined, 'the full columns are tried again after a restart');
}

console.log('insights, week plan, reminders and time-tracking sync tests passed');
