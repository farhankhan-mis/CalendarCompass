import assert from 'node:assert/strict';
import { NO_DATE, emptyState, isEvent, eventMinutes } from './planner.js';
import { parseQuickAdd } from './quickadd.js';
import { listImports, mergeLifeImport, readCalendarFile, readCsv, readLines, setImportDeleted } from './life-import.js';

const at = (y, m, d, h = 23, min = 59) => new Date(y, m - 1, d, h, min);
const local = date => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];
const NOW = at(2026, 12, 7, 8, 0); // Monday morning
const event = lines => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const file = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Family', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const byTitle = (result, title) => result.items.filter(item => item.title === title);

// --- Calendar files: plain entries -------------------------------------------------------
{
  const read = readCalendarFile(file(
    event(['UID:a1', 'SUMMARY:Dentist', 'DTSTART:20261208T150000', 'DTEND:20261208T160000', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'DTSTART:19990101T000000', 'END:VALARM']),
    event(['UID:a2', 'SUMMARY:Rent\\, due', 'DTSTART;VALUE=DATE:20261215', 'DTEND;VALUE=DATE:20261216']),
    event(['UID:a3', 'SUMMARY:Call', 'DTSTART:20261209T140000Z', 'DURATION:PT45M']),
    event(['UID:a4', 'SUMMARY:Flight', 'DTSTART;TZID=America/Los_Angeles:20261210T090000', 'DTEND;TZID=America/Los_Angeles:20261210T113000']),
    event(['UID:a5', 'SUMMARY:Old thing', 'DTSTART:20260101T100000', 'DTEND:20260101T110000']),
    event(['UID:a6', 'SUMMARY:No date']),
    event(['UID:a7', 'SUMMARY:Trip', 'DTSTART:20261212T090000', 'DTEND:20261215T090000']),
    event(['UID:a8', 'SUMMARY:Gone', 'STATUS:CANCELLED', 'DTSTART:20261212T090000']),
    event(['UID:a9', 'SUMMARY:Moved once', 'RECURRENCE-ID:20261212T090000', 'DTSTART:20261212T100000'])
  ), +NOW);
  assert.equal(read.name, 'Family');
  assert.deepEqual([read.items.length, read.past, read.unread], [5, 1, 1]);
  const [dentist] = byTitle(read, 'Dentist');
  assert.deepEqual([dentist.uid, local(dentist.due), local(dentist.ends)], ['life-ics-a1', [2026, 12, 8, 15, 0], [2026, 12, 8, 16, 0]], 'the alarm inside it is ignored');
  const [rent] = byTitle(read, 'Rent, due');
  assert.deepEqual([local(rent.due), rent.ends], [[2026, 12, 15, 23, 59], null], 'an all-day entry is an item due that day');
  const [call] = byTitle(read, 'Call');
  assert.deepEqual([call.due.toISOString(), call.ends.toISOString()], ['2026-12-09T14:00:00.000Z', '2026-12-09T14:45:00.000Z']);
  const [flight] = byTitle(read, 'Flight');
  assert.deepEqual([flight.due.toISOString(), flight.ends.toISOString()], ['2026-12-10T17:00:00.000Z', '2026-12-10T19:30:00.000Z'], 'a named time zone is honoured');
  const [trip] = byTitle(read, 'Trip');
  assert.equal(trip.ends, null, 'longer than a day comes in as an item at its start');
  assert.deepEqual(read.items.map(item => +item.due), [...read.items.map(item => +item.due)].sort((a, b) => a - b), 'in date order');
  // A summer date in a zone with daylight saving.
  const summer = readCalendarFile(file(event(['UID:s', 'SUMMARY:S', 'DTSTART;TZID=America/New_York:20270705T090000'])), +NOW);
  assert.equal(summer.items[0].due.toISOString(), '2027-07-05T13:00:00.000Z');
  assert.deepEqual(readCalendarFile('nothing here', +NOW).items, []);
}

// --- Calendar files: repeats ---------------------------------------------------------------
{
  const read = readCalendarFile(file(
    event(['UID:r1', 'SUMMARY:Gym', 'DTSTART:20260105T180000', 'DTEND:20260105T190000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE']),
    event(['UID:r2', 'SUMMARY:Bins', 'DTSTART;VALUE=DATE:20261103', 'RRULE:FREQ=WEEKLY;INTERVAL=2']),
    event(['UID:r3', 'SUMMARY:Rent', 'DTSTART;VALUE=DATE:20260101', 'RRULE:FREQ=MONTHLY']),
    event(['UID:r4', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:20200310', 'RRULE:FREQ=YEARLY']),
    event(['UID:r5', 'SUMMARY:Pills', 'DTSTART:20261201T080000', 'RRULE:FREQ=DAILY']),
    event(['UID:r6', 'SUMMARY:Board', 'DTSTART:20261214T170000', 'DTEND:20261214T180000', 'RRULE:FREQ=MONTHLY;BYDAY=2MO']),
    event(['UID:r7', 'SUMMARY:Class', 'DTSTART:20260901T100000', 'DTEND:20260901T110000', 'RRULE:FREQ=WEEKLY;UNTIL=20261201T000000Z']),
    event(['UID:r8', 'SUMMARY:Course', 'DTSTART:20261201T100000', 'DTEND:20261201T110000', 'RRULE:FREQ=WEEKLY;UNTIL=20270301T000000Z']),
    event(['UID:r9', 'SUMMARY:Ten times', 'DTSTART:20261210T100000', 'RRULE:FREQ=WEEKLY;COUNT=10']),
    event(['UID:r10', 'SUMMARY:Old odd', 'DTSTART:20260110T100000', 'RRULE:FREQ=MONTHLY;BYDAY=2MO'])
  ), +NOW);
  const gym = byTitle(read, 'Gym');
  assert.deepEqual(gym.map(item => [item.uid, item.repeat, local(item.due), local(item.ends)]), [
    ['life-ics-r1-MO', 'weekly', [2026, 12, 7, 18, 0], [2026, 12, 7, 19, 0]],
    ['life-ics-r1-WE', 'weekly', [2026, 12, 9, 18, 0], [2026, 12, 9, 19, 0]]
  ], 'one weekly item for each weekday, moved up to the next time');
  const [bins] = byTitle(read, 'Bins');
  assert.deepEqual([bins.repeat, local(bins.due)], ['biweekly', [2026, 12, 15, 23, 59]], 'every other week stays in step with the original');
  assert.deepEqual([byTitle(read, 'Rent')[0].repeat, local(byTitle(read, 'Rent')[0].due)], ['monthly', [2027, 1, 1, 23, 59]]);
  assert.deepEqual([byTitle(read, 'Birthday')[0].repeat, local(byTitle(read, 'Birthday')[0].due)], ['yearly', [2027, 3, 10, 23, 59]]);
  assert.deepEqual([byTitle(read, 'Pills')[0].repeat, local(byTitle(read, 'Pills')[0].due)], ['daily', [2026, 12, 8, 8, 0]]);
  const [board] = byTitle(read, 'Board');
  assert.deepEqual([board.repeat, local(board.due), /once/.test(board.note)], ['', [2026, 12, 14, 17, 0], true], 'an unusual rhythm comes in once');
  assert.equal(byTitle(read, 'Class').length, 0, 'a series that has ended is left out');
  assert.match(byTitle(read, 'Course')[0].note, /Stops on/);
  assert.equal(byTitle(read, 'Ten times')[0].repeat, '');
  assert.equal(byTitle(read, 'Old odd').length, 0);
  assert.deepEqual([read.once, read.past], [2, 2]);
}

// --- Pasted lines ----------------------------------------------------------------------------
{
  const read = readLines(['- Pay rent Dec 15 #Bills', '2. Dentist tomorrow 3pm-4pm', '[ ] Call mum every sunday', '[x] water plants', '', '   ', '• #Home'].join('\n'), NOW, ['Bills']);
  assert.deepEqual(read.items.map(item => item.title), ['Pay rent', 'Dentist', 'Call mum', 'Water plants']);
  assert.equal(read.unread, 1);
  assert.deepEqual([read.items[0].list, local(read.items[0].due)], ['Bills', [2026, 12, 15, 23, 59]]);
  assert.deepEqual([local(read.items[1].due), local(read.items[1].ends)], [[2026, 12, 8, 15, 0], [2026, 12, 8, 16, 0]]);
  assert.equal(read.items[2].repeat, 'weekly');
  assert.equal(read.items[3].due, null);
  assert.deepEqual(local(parseQuickAdd('Renew passport 2027-02-03', NOW).due), [2027, 2, 3, 23, 59], 'a date written year first');
  assert.equal(parseQuickAdd('Renew passport 2027-02-03', NOW).title, 'Renew passport');
}

// --- Spreadsheets ----------------------------------------------------------------------------
{
  const read = readCsv([
    'Title,Date,Time,End,List,Repeat,Minutes',
    '"Rent, flat",2026-12-15,,,bills,monthly,',
    'Dentist,12/09/2026,3:00 PM,4:00 PM,Health,,',
    'Tidy desk,,,,,,20',
    'Old,2026-01-05,,,,,',
    'Bad date,sometime,,,,,',
    ',2026-12-20,,,,,',
    'Gym,Dec 10,6pm,,,weekly,45'
  ].join('\r\n'), NOW, ['Bills']);
  assert.deepEqual(read.items.map(item => item.title), ['Rent, flat', 'Dentist', 'Tidy desk', 'Gym']);
  assert.deepEqual([read.unread, read.past], [2, 1]);
  const [rent, dentist, tidy, gym] = read.items;
  assert.deepEqual([rent.list, rent.repeat, local(rent.due)], ['Bills', 'monthly', [2026, 12, 15, 23, 59]]);
  assert.deepEqual([dentist.list, local(dentist.due), local(dentist.ends)], ['Health', [2026, 12, 9, 15, 0], [2026, 12, 9, 16, 0]]);
  assert.deepEqual([tidy.due, tidy.minutes, tidy.list], [null, 20, '']);
  assert.deepEqual([gym.repeat, gym.minutes, local(gym.due)], ['weekly', 45, [2026, 12, 10, 18, 0]]);

  // The column names Outlook writes, and semicolons.
  const outlook = readCsv('Subject;Start Date;Start Time;End Time;Categories\r\nReview;12/11/2026;9:30:00 AM;10:00:00 AM;Work', NOW);
  assert.deepEqual([outlook.items[0].title, outlook.items[0].list, local(outlook.items[0].due), local(outlook.items[0].ends)], ['Review', 'Work', [2026, 12, 11, 9, 30], [2026, 12, 11, 10, 0]]);

  // No heading row: each row is read like a line.
  const plain = readCsv('Buy milk tomorrow\nPost letter friday', NOW);
  assert.deepEqual(plain.items.map(item => [item.title, local(item.due).slice(0, 3)]), [['Buy milk', [2026, 12, 8]], ['Post letter', [2026, 12, 11]]]);
  assert.deepEqual(readCsv('', NOW), { items: [], unread: 0, past: 0 });
}

// --- Adding to Life Compass --------------------------------------------------------------------
{
  const state = emptyState();
  let count = 0;
  const uidFor = () => `life-new-${++count}`;
  const cal = text => readCalendarFile(text, +NOW).items;
  const first = file(
    event(['UID:m1', 'SUMMARY:Dentist', 'DTSTART:20261208T150000', 'DTEND:20261208T160000']),
    event(['UID:m2', 'SUMMARY:Rent', 'DTSTART;VALUE=DATE:20261231', 'RRULE:FREQ=MONTHLY']),
    event(['UID:m3', 'SUMMARY:Haircut', 'DTSTART;VALUE=DATE:20261220'])
  );
  let merged = mergeLifeImport(state.tasks, state.meta, cal(first), 'Family', uidFor, '2026-12-07T13:00:00.000Z');
  assert.deepEqual([merged.added, merged.updated, merged.skipped, merged.source], [3, 0, 0, 'import:2026-12-07T13:00:00.000Z']);
  state.tasks = merged.tasks;
  const find = uid => state.tasks.find(task => task.uid === uid);
  const dentist = find('life-ics-m1');
  assert.deepEqual(Object.keys(dentist), ['uid', 'title', 'course', 'description', 'url', 'due', 'section', 'source', 'canvasDue', 'repeat', 'ends', 'updatedAt', 'deleted']);
  assert.deepEqual([dentist.course, dentist.section, isEvent(dentist), eventMinutes(dentist), state.meta['life-ics-m1'].effort], ['Family', 'life', true, 60, 60]);
  assert.equal(find('life-ics-m2').repeat, 'monthly:31', 'the 31st is remembered for shorter months');
  assert.equal(state.meta['life-ics-m3'].effort, 30);

  // The same file again changes nothing; a changed one updates in place.
  merged = mergeLifeImport(state.tasks, state.meta, cal(first), 'Family', uidFor, '2026-12-08T13:00:00.000Z');
  assert.deepEqual([merged.added, merged.updated, merged.skipped, merged.tasks.length], [0, 0, 3, 3]);
  // Finished and removed things stay as the person left them.
  state.meta['life-ics-m3'].completed = true;
  find('life-ics-m2').deleted = true;
  const second = first.replace('20261208T150000', '20261209T150000').replace('20261208T160000', '20261209T163000').replace('Haircut', 'Haircut!').replace('SUMMARY:Rent', 'SUMMARY:Rent 2');
  merged = mergeLifeImport(state.tasks, state.meta, cal(second), 'Other', uidFor, '2026-12-09T13:00:00.000Z');
  assert.deepEqual([merged.added, merged.updated, merged.skipped], [0, 1, 2]);
  state.tasks = merged.tasks;
  assert.deepEqual([find('life-ics-m1').course, eventMinutes(find('life-ics-m1')), find('life-ics-m1').source, find('life-ics-m3').title, find('life-ics-m2').title],
    ['Family', 90, 'import:2026-12-07T13:00:00.000Z', 'Haircut', 'Rent'], 'an update keeps its list and its import');

  // Pasted items: each line's own list wins, and an exact double is skipped.
  const pasted = () => readLines('Buy milk tomorrow\nPay gas Dec 20 #Bills\nSomeday thing', NOW).items;
  merged = mergeLifeImport(state.tasks, state.meta, pasted(), 'Errands', uidFor, '2026-12-10T13:00:00.000Z');
  assert.deepEqual([merged.added, merged.skipped], [3, 0]);
  state.tasks = merged.tasks;
  assert.deepEqual(state.tasks.filter(task => task.source === merged.source).map(task => [task.title, task.course, task.due === NO_DATE]).sort(),
    [['Buy milk', 'Errands', false], ['Pay gas', 'Bills', false], ['Someday thing', 'Errands', true]]);
  merged = mergeLifeImport(state.tasks, state.meta, pasted(), 'Errands', uidFor, '2026-12-11T13:00:00.000Z');
  assert.deepEqual([merged.added, merged.skipped], [0, 3]);
  assert.equal(mergeLifeImport(state.tasks, state.meta, pasted(), '', uidFor).added, 2, 'no list given means Personal, where only the two unlisted lines are new');

  // The imports, newest first, and removing one.
  const imports = listImports(state.tasks);
  assert.deepEqual(imports.map(item => [item.addedAt, item.total, item.active, item.removed, item.lists]), [
    ['2026-12-10T13:00:00.000Z', 3, 3, false, ['Bills', 'Errands']],
    ['2026-12-07T13:00:00.000Z', 3, 2, false, ['Family']]
  ]);
  assert.equal(setImportDeleted(state.tasks, imports[0].id, true, '2026-12-12T00:00:00.000Z'), 3);
  assert.deepEqual([listImports(state.tasks)[0].removed, state.tasks.find(task => task.title === 'Buy milk').updatedAt], [true, '2026-12-12T00:00:00.000Z']);
  assert.equal(setImportDeleted(state.tasks, imports[0].id, false), 3);
  assert.equal(listImports(state.tasks)[0].active, 3);
  assert.deepEqual(listImports(state.tasks)[1].titles, ['Dentist', 'Haircut', 'Rent']);
}

// --- The bring-it-in guide ------------------------------------------------------------------
{
  const { GUIDES } = await import('./guide.js');
  const pages = ['canvas/calendars', 'life/import'], does = ['canvasFile', 'lifeFile', 'paste'];
  assert.equal(new Set(GUIDES.map(guide => guide.id)).size, GUIDES.length);
  assert.ok(GUIDES.some(guide => guide.section === 'canvas') && GUIDES.some(guide => guide.section === 'life'));
  for (const guide of GUIDES) {
    assert.ok(guide.name && guide.hint && guide.title && guide.steps.length >= 3 && guide.notes.length, guide.id);
    for (const step of [guide.go, guide.also].filter(Boolean)) {
      assert.ok(pages.includes(step.hash) && does.includes(step.does) && step.label, guide.id);
      assert.equal(step.hash.split('/')[0], guide.section, guide.id);
    }
  }
}

console.log('Import and guide tests passed.');
