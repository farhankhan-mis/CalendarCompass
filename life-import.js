// Bringing things into Life Compass from elsewhere: a calendar file from Apple, Google or
// Outlook, a pasted list, or a text or spreadsheet file. Everything is read on the device.
// Pure logic: no DOM and no storage, so it runs in the Node tests.

import { unfoldIcs } from './ics-parser.js';
import { DAY_MS, NO_DATE, nextDue, updateMeta } from './planner.js';
import { parseQuickAdd } from './quickadd.js';

const unescapeText = (value = '') => value.replace(/\\([\\;,nN])/g, (_, char) => (char === 'n' || char === 'N' ? '\n' : char));
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** One line of a calendar entry: its value and the settings written before the colon. */
function field(lines, key) {
  const line = lines.find(item => item.startsWith(`${key}:`) || item.startsWith(`${key};`));
  if (!line) return null;
  const colon = line.indexOf(':');
  const params = {};
  for (const part of line.slice(key.length, colon).split(';').filter(Boolean)) {
    const [name, value = ''] = part.split('=');
    params[name.toUpperCase()] = value.replace(/^"|"$/g, '');
  }
  return { value: line.slice(colon + 1).trim(), params };
}

/** The moment a wall-clock time in a named time zone stands for. Unknown zones read as local time. */
function zoned(y, mo, d, h, mi, s, zone) {
  try {
    const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    const wanted = Date.UTC(y, mo, d, h, mi, s);
    let guess = wanted;
    // Two rounds settle it, including across a daylight-saving change.
    for (let round = 0; round < 2; round++) {
      const parts = Object.fromEntries(format.formatToParts(new Date(guess)).map(part => [part.type, Number(part.value)]));
      guess += wanted - Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    }
    return new Date(guess);
  } catch {
    return new Date(y, mo, d, h, mi, s);
  }
}

/** Reads DTSTART or DTEND. Returns { date, allDay } or null. */
function readMoment(found) {
  if (!found) return null;
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(found.value);
  if (day) return { date: new Date(+day[1], +day[2] - 1, +day[3]), allDay: true };
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z?)$/.exec(found.value);
  if (!match) return null;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map(index => Number(match[index] || 0));
  const date = match[7] ? new Date(Date.UTC(y, mo - 1, d, h, mi, s))
    : found.params.TZID ? zoned(y, mo - 1, d, h, mi, s, found.params.TZID)
    : new Date(y, mo - 1, d, h, mi, s);
  return Number.isNaN(date.getTime()) ? null : { date, allDay: false };
}

/** "PT1H30M", "P1D": a length in milliseconds, or 0. */
function readDuration(value = '') {
  const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!match) return 0;
  const [, w = 0, d = 0, h = 0, m = 0, s = 0] = match.map(part => Number(part || 0));
  return ((w * 7 + d) * 24 * 60 + h * 60 + m) * 60000 + s * 1000;
}

/**
 * Works out what a repeat rule means here. Returns { repeat, days, once, until }:
 * `repeat` is one of the app's rhythms ('' when it has no match), `days` lists the weekdays
 * a weekly rule names, `once` is true for a rule the app cannot follow, and `until` is when
 * the original stops (a Date or null).
 */
function readRule(value) {
  const rule = Object.fromEntries(value.split(';').map(part => part.split('=')).filter(pair => pair.length === 2).map(([key, text]) => [key.toUpperCase(), text.toUpperCase()]));
  const interval = Number(rule.INTERVAL || 1);
  const until = rule.UNTIL ? readMoment({ value: rule.UNTIL, params: {} })?.date || null : null;
  const days = (rule.BYDAY || '').split(',').filter(Boolean);
  const plainDays = days.every(day => WEEKDAYS.includes(day));
  const extra = ['BYSETPOS', 'BYWEEKNO', 'BYYEARDAY', 'BYHOUR', 'BYMINUTE'].some(key => key in rule) || 'COUNT' in rule;
  let repeat = '';
  if (!extra) {
    if (rule.FREQ === 'DAILY' && interval === 1 && !days.length) repeat = 'daily';
    else if (rule.FREQ === 'WEEKLY' && interval <= 2 && plainDays && !rule.BYMONTHDAY) repeat = interval === 1 ? 'weekly' : 'biweekly';
    else if (rule.FREQ === 'MONTHLY' && interval === 1 && !days.length && !(rule.BYMONTHDAY || '').includes(',')) repeat = 'monthly';
    else if (rule.FREQ === 'YEARLY' && interval === 1 && !days.length && !rule.BYMONTHDAY && !(rule.BYMONTH || '').includes(',')) repeat = 'yearly';
  }
  return { repeat, days: repeat === 'weekly' || repeat === 'biweekly' ? days.map(day => WEEKDAYS.indexOf(day)) : [], once: !repeat, until };
}

/**
 * Reads a calendar file. Returns { name, items, past, unread, once }:
 * `items` are ready to add ({ uid, title, due, ends, repeat, note }, with `due` and `ends`
 * as Dates), `past` counts entries already over, `unread` counts ones with no usable date,
 * and `once` counts unusual repeats brought in as a single date.
 */
export function readCalendarFile(text, now = Date.now()) {
  const unfolded = unfoldIcs(String(text || ''));
  const name = unescapeText(/^X-WR-CALNAME[^:\n]*:(.+)$/m.exec(unfolded)?.[1] || '').trim().slice(0, 60);
  const result = { name, items: [], past: 0, unread: 0, once: 0 };
  for (const block of unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || []) {
    const lines = block.replace(/BEGIN:VALARM[\s\S]*?END:VALARM/g, '').split(/\r?\n/);
    // A changed or cancelled single date of a repeating entry: the series itself is what is imported.
    if (field(lines, 'RECURRENCE-ID') || field(lines, 'STATUS')?.value.toUpperCase() === 'CANCELLED') continue;
    const start = readMoment(field(lines, 'DTSTART'));
    if (!start) { result.unread += 1; continue; }
    const title = unescapeText(field(lines, 'SUMMARY')?.value || '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled';
    const id = unescapeText(field(lines, 'UID')?.value || '').trim() || `${title}-${start.date.toISOString()}`;
    const end = readMoment(field(lines, 'DTEND'));
    let length = start.allDay ? 0 : end && !end.allDay ? end.date - start.date : readDuration(field(lines, 'DURATION')?.value);
    // Something timed with no length, or longer than a day, comes in as an item due at its start.
    if (length <= 0 || length > DAY_MS) length = 0;
    const due = start.allDay ? new Date(start.date.getFullYear(), start.date.getMonth(), start.date.getDate(), 23, 59) : start.date;
    const ruleLine = field(lines, 'RRULE');
    const rule = ruleLine ? readRule(ruleLine.value) : { repeat: '', days: [], once: false, until: null };
    if (rule.until && rule.until.getTime() < now) { result.past += 1; continue; }

    // A weekly entry on several weekdays becomes one weekly item for each of them.
    const firsts = rule.days.length > 1
      ? rule.days.map(weekday => ({ suffix: `-${WEEKDAYS[weekday]}`, due: new Date(due.getFullYear(), due.getMonth(), due.getDate() + ((weekday - due.getDay() + 7) % 7), due.getHours(), due.getMinutes()) }))
      : [{ suffix: '', due }];
    for (const first of firsts) {
      let when = first.due;
      const over = when.getTime() + length < now;
      if (over && rule.repeat) when = nextDue({ due: when.toISOString(), repeat: rule.repeat }, now - length);
      else if (over) { result.past += 1; continue; }
      if (rule.once) result.once += 1;
      result.items.push({
        uid: `life-ics-${id}${first.suffix}`.slice(0, 300), title, due: when, ends: length ? new Date(when.getTime() + length) : null, repeat: rule.repeat,
        note: rule.once ? 'Repeats in a way this app cannot follow, so it comes in once.' : rule.repeat && rule.until ? `Stops on ${rule.until.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} in the original. Here it carries on until you remove it.` : ''
      });
    }
  }
  result.items.sort((a, b) => a.due - b.due);
  return result;
}

/**
 * Reads pasted text or a .txt file: one item per line, each read like Quick add. Bullets,
 * numbers and tick boxes at the start of a line are ignored. Returns { items, unread }.
 */
export function readLines(text, now = new Date(), lists = []) {
  const result = { items: [], unread: 0 };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*•–]|\d{1,3}[.)]|\[[ xX]?\])\s+/, '').replace(/^\s*\[[ xX]?\]\s*/, '').trim();
    if (!line) continue;
    const read = parseQuickAdd(line, now, lists);
    if (!read.title) { result.unread += 1; continue; }
    result.items.push({ title: read.title, due: read.due, ends: read.ends, repeat: read.repeat, list: read.list, minutes: read.minutes, note: '' });
  }
  return result;
}

/** Splits spreadsheet text into rows of cells, honouring quotes. */
function csvRows(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const source = String(text || '').replace(/^﻿/, '');
  const separator = (source.split(/\r?\n/)[0].match(/;/g) || []).length > (source.split(/\r?\n/)[0].match(/,/g) || []).length ? ';' : ',';
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === separator) { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell); cell = '';
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

const COLUMNS = {
  title: ['title', 'name', 'task', 'item', 'subject', 'what', 'summary', 'event', 'description'],
  date: ['date', 'due', 'due date', 'day', 'start date', 'when', 'start'],
  time: ['time', 'start time', 'due time'],
  end: ['end', 'end time', 'ends', 'finish'],
  list: ['list', 'category', 'categories', 'calendar', 'group'],
  repeat: ['repeat', 'repeats', 'recurrence', 'every'],
  minutes: ['minutes', 'duration', 'length', 'effort'],
  allDay: ['all day event', 'all day', 'all-day']
};

/**
 * Reads a spreadsheet saved as .csv. With a heading row naming a title column, the columns
 * are read by their headings (title, date, time, end, list, repeat, minutes, or the names
 * Outlook uses). Without one, each row is read as a line of text. Returns { items, unread, past }.
 */
export function readCsv(text, now = new Date(), lists = []) {
  const rows = csvRows(text);
  if (!rows.length) return { items: [], unread: 0, past: 0 };
  const heads = rows[0].map(cell => cell.trim().toLowerCase());
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, names]) => [key, names.map(name => heads.indexOf(name)).find(index => index >= 0) ?? -1]));
  if (at.title < 0) return { ...readLines(rows.map(row => row.join(' ')).join('\n'), now, lists), past: 0 };
  const result = { items: [], unread: 0, past: 0 };
  for (const row of rows.slice(1)) {
    // Seconds on a time ("3:00:00 PM") are dropped.
    const cell = key => (at[key] >= 0 ? String(row[at[key]] || '').trim().replace(/\b(\d{1,2}:\d{2}):\d{2}\b/, '$1') : '');
    const title = cell('title').replace(/\s+/g, ' ').slice(0, 200);
    if (!title) { result.unread += 1; continue; }
    // The date, time and rhythm cells are read the way Quick add reads them; the name is kept as typed.
    const timed = !/^(true|yes|y|1)$/i.test(cell('allDay'));
    const span = !timed ? '' : cell('time') && cell('end') && cell('end') !== cell('time') ? `${cell('time')} to ${cell('end')}` : cell('time');
    const rhythm = cell('repeat') && !/^(no|none|never|false|0)$/i.test(cell('repeat')) ? (/^every\b/i.test(cell('repeat')) ? cell('repeat') : `every ${cell('repeat').replace(/ly$/i, '').replace(/^dai$/i, 'day')}`) : '';
    const read = parseQuickAdd(`x ${cell('date')} ${span} ${rhythm}`, now, lists);
    if (cell('date') && !read.due) { result.unread += 1; continue; }
    if (read.due && !read.repeat && (read.ends || read.due).getTime() < now.getTime()) { result.past += 1; continue; }
    const typed = cell('list').split(/[;,]/)[0].trim().slice(0, 60);
    const minutes = Math.round(Number(cell('minutes')));
    result.items.push({
      title, due: read.due, ends: read.ends, repeat: read.repeat,
      list: lists.find(name => name.toLowerCase() === typed.toLowerCase()) || typed,
      minutes: minutes >= 1 && minutes <= 1440 ? minutes : null, note: ''
    });
  }
  return result;
}

const sameItem = (task, item, list) => task.section === 'life' && !task.deleted && task.title === item.title && task.course === list
  && task.due === (item.due ? item.due.toISOString() : NO_DATE);

/**
 * Adds what was read to Life Compass. Items from a calendar file have ids of their own, so
 * adding the same file again updates them instead of doubling them; something already
 * finished or removed is left as it is. Pasted and spreadsheet items have no ids: one that
 * matches an open item exactly (name, date and list) is skipped. All of them are tagged with
 * this import, so it can be listed and removed. Returns { tasks, added, updated, skipped, source }.
 */
export function mergeLifeImport(tasks, meta, items, list, uidFor, now = new Date().toISOString()) {
  const source = `import:${now}`;
  const fallback = String(list || '').trim().slice(0, 60) || 'Personal';
  const next = [...tasks];
  let added = 0, updated = 0, skipped = 0;
  for (const item of items) {
    const course = item.list || fallback;
    const due = item.due ? item.due.toISOString() : NO_DATE;
    const ends = item.ends ? item.ends.toISOString() : '';
    const index = item.uid ? next.findIndex(task => task.uid === item.uid) : -1;
    if (index >= 0) {
      const old = next[index];
      // Finished, removed, or a repeat that has since moved on: what the person did stands.
      if (old.deleted || meta[old.uid]?.completed) { skipped += 1; continue; }
      const repeat = item.repeat && old.repeat.startsWith(item.repeat) ? old.repeat : item.repeat || '';
      if (old.title === item.title && old.due === due && old.ends === ends && old.repeat === repeat) { skipped += 1; continue; }
      next[index] = { ...old, title: item.title, due, ends, repeat, updatedAt: now };
      updated += 1;
      continue;
    }
    if (!item.uid && next.some(task => sameItem(task, item, course))) { skipped += 1; continue; }
    const uid = item.uid || uidFor();
    const day = item.due ? item.due.getDate() : 0;
    const repeat = (item.repeat === 'monthly' || item.repeat === 'yearly') && day > 28 ? `${item.repeat}:${day}` : item.repeat || '';
    next.push({ uid, title: item.title, course, description: '', url: '', due, section: 'life', source, canvasDue: '', repeat, ends, updatedAt: now, deleted: false });
    const minutes = item.ends ? Math.min(1440, Math.max(1, Math.round((item.ends - item.due) / 60000))) : item.minutes || 30;
    updateMeta(meta, uid, { effort: minutes }, now);
    added += 1;
  }
  return { tasks: next.sort((a, b) => new Date(a.due) - new Date(b.due)), added, updated, skipped, source };
}

/** The imports that brought Life items in, newest first: { id, addedAt, total, active, removed, lists, titles }. */
export function listImports(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    if (task.section !== 'life' || !String(task.source).startsWith('import:')) continue;
    const group = groups.get(task.source) || { id: task.source, addedAt: task.source.slice(7), total: 0, active: 0, lists: new Set(), titles: new Set() };
    group.total += 1;
    if (!task.deleted) group.active += 1;
    group.lists.add(task.course);
    group.titles.add(task.title);
    groups.set(task.source, group);
  }
  return [...groups.values()].map(group => ({ ...group, removed: group.active === 0, lists: [...group.lists].sort(), titles: [...group.titles] })).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

/** Removes (or restores) everything one import brought in. Returns how many changed. */
export function setImportDeleted(tasks, source, deleted, now = new Date().toISOString()) {
  let changed = 0;
  for (const task of tasks) {
    if (task.section === 'life' && task.source === source && task.deleted !== deleted) { task.deleted = deleted; task.updatedAt = now; changed += 1; }
  }
  return changed;
}
