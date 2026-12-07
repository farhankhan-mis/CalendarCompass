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
      byUid.set(incoming.uid, { ...incoming, section: 'canvas', source, canvasDue: '', updatedAt: now, deleted: false });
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
  return { title, course: String(fields.list || '').trim().slice(0, 60) || 'Personal', due: due ? due.toISOString() : NO_DATE };
}

/** Adds an item typed in by hand to Life Compass. Returns { tasks, task }. */
export function addItem(tasks, fields, uid, now = nowIso()) {
  const { title, course, due } = itemFields(fields);
  const task = { uid, title, course, description: '', url: '', due, section: 'life', source: 'manual', canvasDue: '', updatedAt: now, deleted: false };
  return { tasks: sortByDue([...tasks, task]), task };
}

/** Changes the name, list or date of a hand-made item. Returns the new task list. */
export function editItem(tasks, uid, fields, now = nowIso()) {
  const next = itemFields(fields);
  return sortByDue(tasks.map(task => {
    if (task.uid !== uid || task.section !== 'life') return task;
    const changed = ['title', 'course', 'due'].some(field => task[field] !== next[field]);
    return changed ? { ...task, ...next, updatedAt: now } : task;
  }));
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
    if (task.section === 'life') return { ...task, due: iso, updatedAt: now };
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
    return { date: date.toISOString(), items: [], planned: 0, capacity: minutesPerDay };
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
  const queue = [...openTasks].sort((a, b) => new Date(a.due) - new Date(b.due));
  for (const task of queue) {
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
  return !isComplete(meta, task.uid) && isPastDue(task.due, now);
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
