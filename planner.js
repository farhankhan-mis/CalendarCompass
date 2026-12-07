// Pure state and planning logic: no DOM and no storage, so it can be tested in Node
// and reused by the sync layer.

export const DAY_MS = 86400000;
export const DEFAULT_EFFORT = 60;
export const STATE_VERSION = 4;
// Every item belongs to one of the two halves of the app.
export const SECTIONS = ['canvas', 'life'];
// Items without a date keep this far-future one, so sorting, planning and the
// database (which requires a date) all keep working. Show it with hasDate().
export const NO_DATE = '9999-12-31T00:00:00.000Z';
export const hasDate = task => new Date(task.due).getUTCFullYear() < 9000;
// Records saved before timestamps existed get the oldest possible time, so any
// real edit made on another device wins when the two copies are merged.
export const LEGACY_TIMESTAMP = new Date(0).toISOString();

// How often a Life item comes round again. 'monthly:31' also remembers the day of the month
// it belongs on, so a short month does not move it for good.
export const REPEATS = ['daily', 'weekly', 'biweekly', 'monthly', 'yearly'];
const REPEAT_FORM = /^(daily|weekly|biweekly|monthly|yearly)(?::(\d{1,2}))?$/;
/** 'weekly', 'monthly', … or '' for an item that does not repeat. */
export const repeatKind = task => REPEAT_FORM.exec(task?.repeat || '')?.[1] || '';
function repeatValue(kind, due) {
  if (!REPEATS.includes(kind)) return '';
  const day = new Date(due).getDate();
  return (kind === 'monthly' || kind === 'yearly') && day > 28 ? `${kind}:${day}` : kind;
}

// An event happens at a set time: `due` is when it starts and `ends` when it finishes.
// Everything else is a task, due by its date and free to be done earlier.
export const isEvent = task => Boolean(task?.ends);
export const eventMinutes = task => (isEvent(task) ? Math.max(1, Math.round((Date.parse(task.ends) - Date.parse(task.due)) / 60000)) : 0);
const validEnd = (task, due) => task.section === 'life' && task.ends && Date.parse(task.ends) > Date.parse(due) && Date.parse(task.ends) - Date.parse(due) <= DAY_MS;

const CONTENT_FIELDS = ['title', 'course', 'description', 'url', 'due'];
const nowIso = () => new Date().toISOString();

export function emptyState() {
  return { version: STATE_VERSION, tasks: [], meta: {} };
}

/** Only http(s) links are allowed; anything else (javascript:, data:, …) becomes ''. */
export function safeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

function normalizeTask(task) {
  return {
    uid: task.uid,
    title: String(task.title || 'Untitled assignment'),
    course: String(task.course || 'Canvas'),
    description: String(task.description || ''),
    url: safeUrl(task.url),
    due: new Date(task.due).toISOString()
  };
}

/** Accepts anything read from storage and returns a valid current-version state. */
export function migrateState(raw) {
  if (!raw || typeof raw !== 'object') return emptyState();
  const tasks = (Array.isArray(raw.tasks) ? raw.tasks : [])
    .filter(task => task && typeof task.uid === 'string' && task.uid && !Number.isNaN(Date.parse(task.due)))
    .map(task => ({
      ...normalizeTask(task),
      section: task.section === 'life' ? 'life' : 'canvas',
      // Which import first brought this task in ('' for tasks saved before imports were tracked).
      source: typeof task.source === 'string' ? task.source : '',
      // Set when the person moved a Canvas assignment's date: the date Canvas gave it.
      canvasDue: task.section !== 'life' && task.canvasDue && !Number.isNaN(Date.parse(task.canvasDue)) ? new Date(task.canvasDue).toISOString() : '',
      repeat: task.section === 'life' && REPEAT_FORM.test(task.repeat || '') ? task.repeat : '',
      ends: validEnd(task, task.due) ? new Date(task.ends).toISOString() : '',
      updatedAt: task.updatedAt || LEGACY_TIMESTAMP,
      deleted: Boolean(task.deleted)
    }));
  const meta = {};
  const rawMeta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  for (const [uid, entry] of Object.entries(rawMeta)) {
    if (!entry || typeof entry !== 'object') continue;
    meta[uid] = {
      completed: Boolean(entry.completed),
      effort: Number(entry.effort) > 0 ? Number(entry.effort) : DEFAULT_EFFORT,
      notes: String(entry.notes || ''),
      // Minutes the work really took, and when it was finished (both optional).
      actual: Number(entry.actual) > 0 ? Number(entry.actual) : null,
      completedAt: entry.completed && !Number.isNaN(Date.parse(entry.completedAt)) ? new Date(entry.completedAt).toISOString() : null,
      // Picked out by the person as something to focus on.
      pinned: Boolean(entry.pinned),
      updatedAt: entry.updatedAt || LEGACY_TIMESTAMP
    };
  }
  return { version: STATE_VERSION, tasks: sortByDue(tasks), meta };
}

function sortByDue(tasks) {
  return [...tasks].sort((a, b) => new Date(a.due) - new Date(b.due));
}

/**
 * Merges a parsed calendar into the existing tasks by UID. A task's timestamp only
 * changes when its content does, and a task the student removed stays removed.
 * New tasks are tagged with `source`, the time of this import, so the whole import
 * can be listed and removed later. The file's name is deliberately not kept: a Canvas
 * download can carry the private feed token in its name.
 *
 * A date the person changed themselves is kept, as long as Canvas still gives the date
 * it gave before. If the date in Canvas itself has moved, the new official date takes
 * over and the task is listed in `moved`.
 */
export function mergeImport(tasks, imported, now = nowIso(), source = now) {
  const byUid = new Map(tasks.map(task => [task.uid, task]));
  let added = 0, updated = 0, stillRemoved = 0;
  const moved = [];
  for (const item of imported) {
    const incoming = normalizeTask(item);
    const existing = byUid.get(incoming.uid);
    if (!existing) {
      byUid.set(incoming.uid, { ...incoming, section: 'canvas', source, canvasDue: '', repeat: '', ends: '', updatedAt: now, deleted: false });
      added += 1;
      continue;
    }
    if (existing.deleted) stillRemoved += 1;
    const schoolMoved = Boolean(existing.canvasDue) && incoming.due !== existing.canvasDue;
    const next = existing.canvasDue && !schoolMoved ? { ...incoming, due: existing.due } : incoming;
    if (schoolMoved || CONTENT_FIELDS.some(field => existing[field] !== next[field])) {
      byUid.set(incoming.uid, { ...existing, ...next, canvasDue: schoolMoved ? '' : existing.canvasDue || '', updatedAt: now });
      updated += 1;
      if (schoolMoved && !existing.deleted) moved.push({ uid: incoming.uid, title: incoming.title, due: incoming.due });
    }
  }
  return { tasks: sortByDue([...byUid.values()]), added, updated, stillRemoved, moved };
}

/**
 * The imports that brought tasks in, newest first. Each is
 * { id, addedAt, total, active, removed, courses }; `removed` means every task in it
 * is currently removed. Tasks from before imports were tracked share the id ''.
 */
export function listCalendars(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    if (task.section === 'life') continue; // typed in by hand, not from a file
    const id = task.source || '';
    const group = groups.get(id) || { id, addedAt: Number.isNaN(Date.parse(id)) ? null : id, total: 0, active: 0, courses: new Set() };
    group.total += 1;
    if (!task.deleted) group.active += 1;
    group.courses.add(task.course);
    groups.set(id, group);
  }
  return [...groups.values()]
    .map(group => ({ ...group, removed: group.active === 0, courses: [...group.courses].sort() }))
    .sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
}

/** Removes (or restores) every task that came from one import. Returns how many changed. */
export function setCalendarDeleted(tasks, source, deleted, now = nowIso()) {
  let changed = 0;
  for (const task of tasks) {
    if (task.section !== 'life' && (task.source || '') === source && task.deleted !== deleted) {
      task.deleted = deleted; task.updatedAt = now; changed += 1;
    }
  }
  return changed;
}

/** What a hand-made item needs: a title, a list name, and an optional date. */
function itemFields(fields) {
  const title = String(fields.title || '').trim().slice(0, 200);
  if (!title) throw new Error('Give it a name first.');
  const due = fields.due ? new Date(fields.due) : null;
  if (due && Number.isNaN(due.getTime())) throw new Error('That date is not valid.');
  const kind = REPEATS.includes(fields.repeat) ? fields.repeat : '';
  if (kind && !due) throw new Error('Choose a date for something that repeats.');
  let ends = '';
  if (fields.ends) {
    const end = new Date(fields.ends);
    if (!due) throw new Error('An event needs a date and a start time.');
    if (Number.isNaN(end.getTime()) || end <= due) throw new Error('The end time must be after the start.');
    if (end - due > DAY_MS) throw new Error('An event can last one day at most.');
    ends = end.toISOString();
  }
  return { title, course: String(fields.list || '').trim().slice(0, 60) || 'Personal', due: due ? due.toISOString() : NO_DATE, kind, ends };
}

/** Adds an item typed in by hand to Life Compass. Returns { tasks, task }. */
export function addItem(tasks, fields, uid, now = nowIso()) {
  const { title, course, due, kind, ends } = itemFields(fields);
  const task = { uid, title, course, description: '', url: '', due, section: 'life', source: 'manual', canvasDue: '', repeat: repeatValue(kind, due), ends, updatedAt: now, deleted: false };
  return { tasks: sortByDue([...tasks, task]), task };
}

/**
 * Changes the name, list, date, repeat or end time of a hand-made item. Leave `repeat` out
 * to keep whatever the item has; leave `ends` out and an event keeps its length.
 * Returns the new task list.
 */
export function editItem(tasks, uid, fields, now = nowIso()) {
  const current = tasks.find(task => task.uid === uid && task.section === 'life');
  if (!current) return tasks;
  const given = { ...fields };
  if (given.repeat === undefined) given.repeat = repeatKind(current);
  if (given.ends === undefined) given.ends = current.ends && given.due ? new Date(new Date(given.due).getTime() + Date.parse(current.ends) - Date.parse(current.due)) : null;
  const { kind, ...next } = itemFields(given);
  // Same rhythm and same date: keep the remembered day of the month.
  next.repeat = kind === repeatKind(current) && next.due === current.due ? current.repeat : repeatValue(kind, next.due);
  const changed = ['title', 'course', 'due', 'repeat', 'ends'].some(field => current[field] !== next[field]);
  return changed ? sortByDue(tasks.map(task => (task === current ? { ...task, ...next, updatedAt: now } : task))) : tasks;
}

/** When a repeating item next comes round: the first time after both its own date and `now`. */
export function nextDue(task, now = Date.now()) {
  const match = REPEAT_FORM.exec(task.repeat || '');
  if (!match || !hasDate(task)) return null;
  const [, kind, anchor] = match;
  const from = new Date(task.due);
  const days = { daily: 1, weekly: 7, biweekly: 14 }[kind];
  const step = count => {
    const date = new Date(from);
    if (days) { date.setDate(date.getDate() + days * count); return date; }
    // Monthly and yearly land on the remembered day, or the last day of a shorter month.
    date.setDate(1);
    date.setMonth(date.getMonth() + (kind === 'monthly' ? count : 12 * count));
    date.setDate(Math.min(Number(anchor) || from.getDate(), new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
    return date;
  };
  let count = days ? Math.max(1, Math.floor((now - from) / (days * DAY_MS))) : 1;
  while (step(count) <= now && count < 5000) count += 1;
  return step(count);
}
// An event that moves keeps its length.
const shiftEnd = (task, due) => (task.ends ? new Date(Date.parse(due) + Date.parse(task.ends) - Date.parse(task.due)).toISOString() : '');
const seriesOf = uid => uid.replace(/~\d{8}$/, '');
// The same occurrence gets the same id on every device, so ticking it on two of them makes one.
const occurrenceUid = (uid, due) => `${seriesOf(uid)}~${due.slice(0, 10).replace(/-/g, '')}`;

/**
 * A repeating item was ticked off: adds its next occurrence, carrying over the estimate and
 * notes, or brings it back if it had been taken away. Returns { tasks, next } (next is null
 * when nothing repeats).
 */
export function addNextOccurrence(tasks, meta, uid, now = nowIso()) {
  const task = tasks.find(item => item.uid === uid);
  const date = task && task.section === 'life' && !task.deleted ? nextDue(task, Date.parse(now)) : null;
  if (!date) return { tasks, next: null };
  const due = date.toISOString(), id = occurrenceUid(uid, due);
  const existing = tasks.find(item => item.uid === id);
  if (existing) {
    if (!existing.deleted) return { tasks, next: existing };
    const next = { ...existing, deleted: false, updatedAt: now };
    return { tasks: tasks.map(item => (item === existing ? next : item)), next };
  }
  const next = { ...task, uid: id, due, ends: shiftEnd(task, due), updatedAt: now, deleted: false };
  const entry = meta[uid];
  if (entry && (entry.effort !== DEFAULT_EFFORT || entry.notes)) updateMeta(meta, id, { effort: entry.effort, notes: entry.notes }, now);
  return { tasks: sortByDue([...tasks, next]), next };
}

/**
 * The tick was taken back: the occurrence that followed goes too, unless it has itself
 * been finished. Returns the new task list.
 */
export function dropNextOccurrence(tasks, meta, uid, now = nowIso()) {
  const task = tasks.find(item => item.uid === uid);
  if (!task || !repeatKind(task)) return tasks;
  const series = seriesOf(uid);
  const following = tasks.filter(item => item.uid !== uid && seriesOf(item.uid) === series && item.due > task.due)
    .sort((a, b) => a.due.localeCompare(b.due))[0];
  if (!following || following.deleted || meta[following.uid]?.completed) return tasks;
  return tasks.map(item => (item === following ? { ...item, deleted: true, updatedAt: now } : item));
}

/** Each time an event happens between `from` and `to`: itself, then its repeats still to come. */
function occurrences(task, from, to) {
  const length = Date.parse(task.ends) - Date.parse(task.due);
  const found = [];
  let current = task;
  for (let count = 0; count < 400; count++) {
    const start = Date.parse(current.due);
    if (start >= to) break;
    if (start + length > from) found.push({ start, end: start + length });
    // Jump straight to the first round that could reach `from`, then go one at a time.
    const next = nextDue(current, Math.max(start, from - length));
    if (!next) break;
    current = { ...current, due: next.toISOString() };
  }
  return found;
}

/**
 * The open events that overlap `candidate`. Each is { task, start, end }, the overlapping
 * occurrence in milliseconds. Repeating events are followed forward, so a one-off
 * appointment weeks away is still caught against a weekly class. With `ahead`, a repeating
 * candidate's own future rounds are checked too (for the moment it is being saved).
 */
export function findClashes(tasks, meta, candidate, { ahead = false, weeks = 8 } = {}) {
  if (!isEvent(candidate)) return [];
  const from = Date.parse(candidate.due);
  const to = ahead && repeatKind(candidate) ? from + weeks * 7 * DAY_MS : Date.parse(candidate.ends);
  const mine = occurrences(candidate, from, to);
  const clashes = [];
  for (const other of tasks) {
    if (!isEvent(other) || other.deleted || meta[other.uid]?.completed) continue;
    if (seriesOf(other.uid) === seriesOf(candidate.uid)) continue; // itself, or its own next round
    const hit = occurrences(other, from, to).find(theirs => mine.some(one => one.start < theirs.end && theirs.start < one.end));
    if (hit) clashes.push({ task: other, start: hit.start, end: hit.end });
  }
  return clashes.sort((a, b) => a.start - b.start);
}

/** The Life lists in use, in name order, each with how many items it holds and how many are open. */
export function listLists(tasks, meta) {
  const lists = new Map();
  for (const task of tasks) {
    if (task.section !== 'life' || task.deleted) continue;
    const list = lists.get(task.course) || { name: task.course, total: 0, open: 0 };
    list.total += 1;
    if (!meta[task.uid]?.completed) list.open += 1;
    lists.set(task.course, list);
  }
  return [...lists.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Renames a Life list, taking every item in it along (removed ones too, so restoring one
 * puts it in the right place). Naming a list that already exists merges the two, using
 * that list's spelling. Returns { tasks, name, moved }.
 */
export function renameList(tasks, from, to, now = nowIso()) {
  const typed = String(to || '').trim().slice(0, 60);
  if (!typed) throw new Error('Give the list a name.');
  const name = tasks.find(task => task.section === 'life' && task.course !== from && task.course.toLowerCase() === typed.toLowerCase())?.course || typed;
  let moved = 0;
  const next = tasks.map(task => {
    if (task.section !== 'life' || task.course !== from || name === from) return task;
    moved += 1;
    return { ...task, course: name, updatedAt: now };
  });
  return { tasks: moved ? next : tasks, name, moved };
}

/** Removes every item in a Life list (they can be restored one by one). Returns how many. */
export function removeList(tasks, name, now = nowIso()) {
  let removed = 0;
  for (const task of tasks) {
    if (task.section === 'life' && task.course === name && !task.deleted) { task.deleted = true; task.updatedAt = now; removed += 1; }
  }
  return removed;
}

/**
 * Moves a task's due date. For a Canvas assignment the date Canvas gave is remembered in
 * `canvasDue`, so it can be shown and gone back to; setting the date back to that one
 * clears it. Returns the new task list.
 */
export function changeDue(tasks, uid, due, now = nowIso()) {
  const date = new Date(due);
  if (Number.isNaN(date.getTime())) throw new Error('That date is not valid.');
  const iso = date.toISOString();
  return sortByDue(tasks.map(task => {
    if (task.uid !== uid || task.due === iso) return task;
    if (task.section === 'life') return { ...task, due: iso, repeat: repeatValue(repeatKind(task), iso), ends: shiftEnd(task, iso), updatedAt: now };
    const original = task.canvasDue || task.due;
    return { ...task, due: iso, canvasDue: iso === original ? '' : original, updatedAt: now };
  }));
}

/** Changes a task's completion, effort, or notes and stamps the change. */
export function updateMeta(meta, uid, changes, now = nowIso()) {
  const before = meta[uid];
  const next = {
    completed: false, effort: DEFAULT_EFFORT, notes: '', actual: null, completedAt: null, pinned: false,
    ...before, ...changes, updatedAt: now
  };
  // Finishing stamps the moment; reopening forgets it and the time it took.
  if (next.completed && !before?.completed) next.completedAt = changes.completedAt || now;
  if (!next.completed) { next.completedAt = null; next.actual = null; }
  meta[uid] = next;
  return next;
}

/**
 * Learns how long work really takes compared with the estimates, from finished tasks
 * where the student recorded the actual time. Uses the median ratio, so one odd task
 * does not skew it, per course (2+ samples) and overall (3+ samples), kept within 0.5x-2.5x.
 */
export function learnFactors(tasks, meta) {
  const byCourse = new Map(), bySection = new Map(), all = [];
  for (const task of tasks) {
    const entry = meta[task.uid];
    if (task.deleted || !entry?.completed || !(entry.actual > 0)) continue;
    const ratio = entry.actual / (Number(entry.effort) || DEFAULT_EFFORT);
    all.push(ratio);
    if (task.section) bySection.set(task.section, [...(bySection.get(task.section) || []), ratio]);
    if (!byCourse.has(task.course)) byCourse.set(task.course, []);
    byCourse.get(task.course).push(ratio);
  }
  const median = list => {
    const sorted = [...list].sort((a, b) => a - b), mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const bound = value => Math.min(2.5, Math.max(0.5, value));
  const courses = {};
  for (const [course, list] of byCourse) if (list.length >= 2) courses[course] = bound(median(list));
  // Schoolwork and errands run over in different ways, so each section also gets its own figure.
  const sections = {};
  for (const [section, list] of bySection) if (list.length >= 3) sections[section] = bound(median(list));
  return { overall: all.length >= 3 ? bound(median(all)) : 1, courses, sections, samples: all.length };
}

/** The estimate for a task, corrected by what was learned, rounded to 5 minutes. */
export function expectedMinutes(task, meta, factors = null) {
  // Most specific first: this course or list, then this section, then everything.
  const general = task.section ? factors?.sections?.[task.section] ?? 1 : factors?.overall ?? 1;
  const factor = factors?.courses?.[task.course] ?? general;
  return Math.max(5, Math.round((effortOf(meta, task.uid) * factor) / 5) * 5);
}

/**
 * Spreads open work over the coming days, earliest deadline first, never planning more
 * than `minutesPerDay` on a day and never planning a task after its deadline if it can
 * be avoided. Earliest-deadline-first is the ordering that meets every deadline whenever
 * meeting them all is possible, so anything left over is a real overload, reported in
 * `atRisk` with how many minutes do not fit. Looks two weeks ahead so that a big task due
 * early next week starts this week; returns the first `days` days.
 */
export function buildWeekPlan(openTasks, meta, minutesPerDay, now = Date.now(), factors = null, days = 7) {
  const horizon = days * 2;
  const first = startOfDay(now);
  const slots = Array.from({ length: horizon }, (_, index) => {
    const date = new Date(first);
    date.setDate(first.getDate() + index);
    return { date: date.toISOString(), items: [], planned: 0, capacity: minutesPerDay, events: 0 };
  });
  const place = (task, need, from, to, late) => {
    for (let index = from; index <= to && need > 0; index++) {
      const slot = slots[index];
      const minutes = Math.min(need, slot.capacity - slot.planned);
      if (minutes <= 0) continue;
      slot.items.push({ task, minutes, late });
      slot.planned += minutes;
      need -= minutes;
    }
    return need;
  };
  const atRisk = [];
  let needed = 0;
  // Events go on their own day first and use up its time; work is then fitted around them.
  // One that has already passed is not planned: it shows as overdue until it is ticked off.
  const queue = [...openTasks].sort((a, b) => new Date(a.due) - new Date(b.due));
  for (const task of queue.filter(isEvent)) {
    const slot = slots[daysUntil(task.due, now)];
    if (!slot || Date.parse(task.ends) <= now) continue;
    const minutes = eventMinutes(task);
    slot.items.push({ task, minutes, late: false, event: true });
    slot.planned += minutes;
    slot.events += minutes;
    if (daysUntil(task.due, now) < days) needed += minutes;
  }
  for (const task of queue) {
    if (isEvent(task)) continue;
    const dueIn = daysUntil(task.due, now);
    if (dueIn >= horizon) continue;
    const need = expectedMinutes(task, meta, factors);
    if (dueIn < days) needed += need;
    const lastDay = Math.max(0, dueIn);
    const short = place(task, need, 0, lastDay, dueIn < 0);
    if (short > 0) {
      if (dueIn >= 0) atRisk.push({ task, shortBy: short });
      place(task, short, lastDay + 1, horizon - 1, true);
    }
  }
  return { days: slots.slice(0, days), atRisk, needed, capacity: minutesPerDay * days, overloaded: atRisk.length > 0 };
}

/** Marks a task removed (or restores it) without dropping the record, so the change can sync. */
export function setDeleted(tasks, uid, deleted, now = nowIso()) {
  const task = tasks.find(item => item.uid === uid);
  if (task && task.deleted !== deleted) { task.deleted = deleted; task.updatedAt = now; }
  return task;
}

export function isComplete(meta, uid) { return Boolean(meta[uid]?.completed); }
export function effortOf(meta, uid) { return Number(meta[uid]?.effort) || DEFAULT_EFFORT; }

function startOfDay(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** Whole calendar days from today to the due date: 0 = today, 1 = tomorrow, -1 = yesterday. */
export function daysUntil(due, now = Date.now()) {
  return Math.round((startOfDay(due) - startOfDay(now)) / DAY_MS);
}

export function isPastDue(due, now = Date.now()) {
  return new Date(due).getTime() < new Date(now).getTime();
}

export function isOverdue(task, meta, now = Date.now()) {
  // An event is only late once it has finished.
  return !isComplete(meta, task.uid) && isPastDue(task.ends || task.due, now);
}

export function priority(task, meta, now = Date.now()) {
  const days = daysUntil(task.due, now);
  const urgency = isPastDue(task.due, now) ? 140 : days === 0 ? 120 : Math.max(15, 100 - days * 12);
  return urgency + Math.min(effortOf(meta, task.uid) / 3, 50);
}

export function rankByPriority(tasks, meta, now = Date.now()) {
  return [...tasks].sort((a, b) => priority(b, meta, now) - priority(a, meta, now));
}

/** Fills the available minutes with the highest-priority tasks; the last one may be partial. */
export function buildPlan(openTasks, meta, availableMinutes, now = Date.now()) {
  let remaining = availableMinutes;
  const plan = [];
  for (const task of rankByPriority(openTasks, meta, now)) {
    if (remaining <= 0) break;
    const minutes = Math.min(effortOf(meta, task.uid), remaining);
    plan.push({ task, minutes });
    remaining -= minutes;
  }
  return plan;
}

export function isPinned(meta, uid) { return Boolean(meta[uid]?.pinned); }

/** Midnight (local time) on the Monday after the week that starts at `start`. */
function weekAfter(start) {
  const next = new Date(start);
  next.setDate(next.getDate() + 7);
  return next.getTime();
}
const finishedSince = (meta, uid, start) => Date.parse(meta[uid]?.completedAt || '') >= start;

/** Everything ticked off since Monday, most recent first: the place to undo a wrong tick. */
export function finishedThisWeek(tasks, meta, now = Date.now()) {
  const start = weekStart(now);
  return tasks
    .filter(task => !task.deleted && isComplete(meta, task.uid) && finishedSince(meta, task.uid, start))
    .sort((a, b) => Date.parse(meta[b.uid].completedAt) - Date.parse(meta[a.uid].completedAt));
}

/**
 * Pinned items that still matter this week: open ones, and ones finished since Monday.
 * Older finished picks drop out of the count by themselves.
 */
export function picksProgress(tasks, meta, now = Date.now()) {
  const start = weekStart(now);
  let done = 0, total = 0;
  for (const task of tasks) {
    if (task.deleted || !isPinned(meta, task.uid)) continue;
    const complete = isComplete(meta, task.uid);
    if (complete && !finishedSince(meta, task.uid, start)) continue;
    total += 1;
    if (complete) done += 1;
  }
  return { done, total };
}

/**
 * Narrows a plan to chosen groups and/or pinned items. `focus.groups` is a list of group
 * names (none chosen means every group); `groupOf` says which group a task belongs to.
 */
export function applyFocus(tasks, meta, focus, groupOf) {
  const groups = focus?.groups?.length ? new Set(focus.groups) : null;
  return tasks.filter(task => (!groups || groups.has(groupOf(task))) && (!focus?.picks || isPinned(meta, task.uid)));
}

/**
 * Sorts tasks under headings: overdue, due this week, one group per later week,
 * no date, and finished. Empty groups are left out. Weeks run Monday to Sunday.
 */
export function groupByWeek(tasks, meta, now = Date.now()) {
  const start = weekStart(now), end = weekAfter(start);
  const groups = new Map();
  const put = (order, group, task) => {
    if (!groups.has(order)) groups.set(order, { ...group, order, tasks: [] });
    groups.get(order).tasks.push(task);
  };
  for (const task of sortByDue(tasks)) {
    const due = +new Date(task.due);
    if (isComplete(meta, task.uid)) put(Infinity, { kind: 'done' }, task);
    else if (!hasDate(task)) put(Number.MAX_SAFE_INTEGER, { kind: 'nodate' }, task);
    else if (due < now) put(-1, { kind: 'overdue' }, task);
    else if (due < end) put(0, { kind: 'week', start, end }, task);
    else { const from = weekStart(due); put(from, { kind: 'later', start: from, end: weekAfter(from) }, task); }
  }
  return [...groups.values()].sort((a, b) => a.order - b.order).map(({ order, ...group }) => group);
}

/** Midnight (local time) on the Monday of the week containing `now`. */
export function weekStart(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/**
 * How much of this week's work is finished, Monday to Sunday.
 * Counts everything due this week, plus anything left over from before: still open,
 * or finished during this week. Items without a date, and removed items, are left out.
 */
export function weekProgress(tasks, meta, now = Date.now()) {
  const start = weekStart(now);
  const end = weekAfter(start);
  let done = 0, total = 0;
  for (const task of tasks) {
    if (task.deleted || !hasDate(task)) continue;
    const due = +new Date(task.due);
    if (due >= end) continue;
    const complete = isComplete(meta, task.uid);
    if (due < start) {
      const finishedAt = complete ? Date.parse(meta[task.uid].completedAt || '') : NaN;
      if (complete && !(finishedAt >= start)) continue;
    }
    total += 1;
    if (complete) done += 1;
  }
  return { done, total, start, end };
}

const dayKeyOf = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** '2026-12-07' for a Date or anything a Date can be made from, in local time. */
export const dayKey = value => dayKeyOf(new Date(value));

/**
 * One month laid out as weeks, Monday first, for the calendar pages. Returns
 * { weeks: [[day × 7]] }, each day { key, date, inMonth, today, items }. An item is
 * { task, when, ends, done, ghost }: `when` and `ends` are times in milliseconds (`ends` 0 for
 * something that is not an event). Finished things stay on their day, marked done. Something
 * that repeats is also shown on its coming dates as a `ghost`: not a saved item yet, only where
 * it will land. Removed and undated things are left out.
 */
export function monthGrid(tasks, meta, year, month, now = Date.now()) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7;
  const count = Math.ceil((lead + new Date(year, month + 1, 0).getDate()) / 7) * 7;
  const today = dayKeyOf(new Date(now));
  const days = Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month, 1 - lead + index);
    return { key: dayKeyOf(date), date, inMonth: date.getMonth() === first.getMonth(), today: dayKeyOf(date) === today, items: [] };
  });
  const byKey = new Map(days.map(day => [day.key, day]));
  const from = +days[0].date, to = +new Date(year, month, 1 - lead + count);
  for (const task of tasks) {
    if (task.deleted || !hasDate(task)) continue;
    const start = Date.parse(task.due), length = task.ends ? Date.parse(task.ends) - start : 0;
    const done = isComplete(meta, task.uid);
    byKey.get(dayKeyOf(new Date(start)))?.items.push({ task, when: start, ends: length ? start + length : 0, done, ghost: false });
    if (!task.repeat || done) continue;
    // The dates it will come round on, as far as this page shows.
    let current = task;
    for (let round = 0; round < 70; round++) {
      const next = nextDue(current, Math.max(Date.parse(current.due), from - 1));
      if (!next || +next >= to) break;
      byKey.get(dayKeyOf(next))?.items.push({ task, when: +next, ends: length ? +next + length : 0, done: false, ghost: true });
      current = { ...current, due: next.toISOString() };
    }
  }
  for (const day of days) day.items.sort((a, b) => a.when - b.when || a.task.title.localeCompare(b.task.title));
  return { weeks: Array.from({ length: count / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7)) };
}
