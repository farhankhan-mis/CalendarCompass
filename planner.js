// Pure state and planning logic: no DOM and no storage, so it can be tested in Node
// and reused by the sync layer.

export const DAY_MS = 86400000;
export const DEFAULT_EFFORT = 60;
export const STATE_VERSION = 3;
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
      // Which import first brought this task in ('' for tasks saved before imports were tracked).
      source: typeof task.source === 'string' ? task.source : '',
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
 */
export function mergeImport(tasks, imported, now = nowIso(), source = now) {
  const byUid = new Map(tasks.map(task => [task.uid, task]));
  let added = 0, updated = 0, stillRemoved = 0;
  for (const item of imported) {
    const incoming = normalizeTask(item);
    const existing = byUid.get(incoming.uid);
    if (!existing) {
      byUid.set(incoming.uid, { ...incoming, source, updatedAt: now, deleted: false });
      added += 1;
      continue;
    }
    if (existing.deleted) stillRemoved += 1;
    if (CONTENT_FIELDS.some(field => existing[field] !== incoming[field])) {
      byUid.set(incoming.uid, { ...existing, ...incoming, updatedAt: now });
      updated += 1;
    }
  }
  return { tasks: sortByDue([...byUid.values()]), added, updated, stillRemoved };
}

/**
 * The imports that brought tasks in, newest first. Each is
 * { id, addedAt, total, active, removed, courses }; `removed` means every task in it
 * is currently removed. Tasks from before imports were tracked share the id ''.
 */
export function listCalendars(tasks) {
  const groups = new Map();
  for (const task of tasks) {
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
    if ((task.source || '') === source && task.deleted !== deleted) {
      task.deleted = deleted; task.updatedAt = now; changed += 1;
    }
  }
  return changed;
}

/** Changes a task's completion, effort, or notes and stamps the change. */
export function updateMeta(meta, uid, changes, now = nowIso()) {
  meta[uid] = {
    completed: false, effort: DEFAULT_EFFORT, notes: '',
    ...meta[uid], ...changes, updatedAt: now
  };
  return meta[uid];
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
