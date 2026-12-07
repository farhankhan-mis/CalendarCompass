// Sync engine: pure merge logic plus one orchestrating function that talks to an injected API.
// No DOM, no storage, no network of its own, so it runs unchanged in the Node tests.
//
// Rules:
//  - Each task and each task's completion/effort/notes record is merged on its own.
//  - The copy with the newer updatedAt wins; on an exact tie the server's copy wins,
//    so every device settles on the same answer.
//  - `known` remembers the updatedAt the server is known to hold for each record.
//    Anything whose local updatedAt differs from that still needs to be uploaded.

import { DEFAULT_EFFORT, safeUrl } from './planner.js';

export const TASK_COLUMNS = ['uid', 'title', 'course', 'url', 'due', 'deleted', 'source', 'section', 'canvas_due', 'repeats', 'ends_at', 'updated_at', 'synced_at'];
// Older databases lack the newer columns. Each step down drops the most recent one:
// without supabase/010 (ends_at), without supabase/009 (repeats), without supabase/008 (canvas_due), then without supabase/006 (section),
// then also without supabase/004 (source).
const without = (...names) => TASK_COLUMNS.filter(column => !names.includes(column));
const TASK_TIERS = [[], ['ends_at'], ['ends_at', 'repeats'], ['ends_at', 'repeats', 'canvas_due'], ['ends_at', 'repeats', 'canvas_due', 'section'], ['ends_at', 'repeats', 'canvas_due', 'section', 'source']].map(names => without(...names));
const REPEAT_FORM = /^(daily|weekly|biweekly|monthly|yearly)(:\d{1,2})?$/;
export const META_COLUMNS = ['uid', 'completed', 'effort', 'notes', 'actual_minutes', 'completed_at', 'pinned', 'updated_at', 'synced_at'];
// Each step down drops the most recent addition: without supabase/007 (pinned),
// then also without supabase/005 (actual_minutes, completed_at).
const META_TIERS = [
  META_COLUMNS,
  META_COLUMNS.filter(column => column !== 'pinned'),
  META_COLUMNS.filter(column => !['pinned', 'actual_minutes', 'completed_at'].includes(column))
];
const PAGE_SIZE = 500;
const PUSH_CHUNK = 200;
// Each pull re-reads the last minute before its bookmark, in case a row written by
// another device was still being saved when the previous pull ran. Re-reading is harmless.
const OVERLAP_MS = 60000;

export function emptySyncState() {
  return { userId: null, cursors: { tasks: null, task_meta: null }, known: { tasks: {}, task_meta: {} }, lastSyncedAt: null, waitingPins: [], waitingDates: [], waitingRepeats: [], waitingEvents: [] };
}

/** Accepts anything read from storage and returns a valid sync state. */
export function normalizeSyncState(raw) {
  const base = emptySyncState();
  if (!raw || typeof raw !== 'object') return base;
  const map = value => (value && typeof value === 'object' ? { ...value } : {});
  return {
    userId: typeof raw.userId === 'string' ? raw.userId : null,
    cursors: { tasks: raw.cursors?.tasks || null, task_meta: raw.cursors?.task_meta || null },
    known: { tasks: map(raw.known?.tasks), task_meta: map(raw.known?.task_meta) },
    lastSyncedAt: raw.lastSyncedAt || null,
    waitingPins: Array.isArray(raw.waitingPins) ? raw.waitingPins.filter(uid => typeof uid === 'string') : [],
    waitingDates: Array.isArray(raw.waitingDates) ? raw.waitingDates.filter(uid => typeof uid === 'string') : [],
    waitingRepeats: Array.isArray(raw.waitingRepeats) ? raw.waitingRepeats.filter(uid => typeof uid === 'string') : [],
    waitingEvents: Array.isArray(raw.waitingEvents) ? raw.waitingEvents.filter(uid => typeof uid === 'string') : []
  };
}

const clamp = (value, max) => String(value ?? '').slice(0, max);
const iso = value => new Date(value).toISOString();
const valid = value => !Number.isNaN(Date.parse(value));

// The description is deliberately not uploaded: the app never shows it, so it stays on the device.
export function taskToRow(task) {
  return {
    uid: task.uid, title: clamp(task.title, 500), course: clamp(task.course, 200), url: clamp(task.url, 2000),
    due: task.due, deleted: Boolean(task.deleted), source: clamp(task.source, 64),
    section: task.section === 'life' ? 'life' : 'canvas', canvas_due: task.canvasDue || null,
    repeats: task.section === 'life' && REPEAT_FORM.test(task.repeat || '') ? task.repeat : '',
    ends_at: task.section === 'life' && task.ends ? task.ends : null, updated_at: task.updatedAt
  };
}
export function metaToRow(uid, entry) {
  const effort = Math.round(Number(entry.effort)) || DEFAULT_EFFORT;
  return {
    uid, completed: Boolean(entry.completed), effort: Math.min(1440, Math.max(1, effort)),
    notes: clamp(entry.notes, 10000),
    actual_minutes: entry.actual > 0 ? Math.min(6000, Math.round(entry.actual)) : null,
    completed_at: entry.completed && entry.completedAt ? entry.completedAt : null,
    pinned: Boolean(entry.pinned), updated_at: entry.updatedAt
  };
}

function rowToTask(row, local) {
  // An end time only makes sense after the start, whichever copy it comes from.
  const ends = 'ends_at' in row ? (valid(row.ends_at) ? iso(row.ends_at) : '') : (local?.ends || '');
  return {
    uid: row.uid, title: String(row.title || 'Untitled assignment'), course: String(row.course || 'Canvas'),
    description: local?.description || '', url: safeUrl(row.url), due: iso(row.due),
    // A database without the source column leaves what this device already knows.
    // Same field order as planner.js, so an unchanged record compares as unchanged.
    section: typeof row.section === 'string' ? (row.section === 'life' ? 'life' : 'canvas') : (local?.section || 'canvas'),
    source: typeof row.source === 'string' ? row.source : (local?.source || ''),
    canvasDue: 'canvas_due' in row ? (valid(row.canvas_due) ? iso(row.canvas_due) : '') : (local?.canvasDue || ''),
    repeat: 'repeats' in row ? (REPEAT_FORM.test(row.repeats || '') ? row.repeats : '') : (local?.repeat || ''),
    ends: ends && Date.parse(ends) > Date.parse(row.due) ? ends : '',
    updatedAt: iso(row.updated_at), deleted: Boolean(row.deleted)
  };
}
function rowToMeta(row, local) {
  const completed = Boolean(row.completed);
  // A database without the time-tracking columns leaves what this device already knows.
  const tracked = 'actual_minutes' in row || 'completed_at' in row;
  const actual = tracked ? (Number(row.actual_minutes) > 0 ? Number(row.actual_minutes) : null) : (local?.actual ?? null);
  const completedAt = tracked ? (valid(row.completed_at) ? iso(row.completed_at) : null) : (local?.completedAt ?? null);
  return {
    completed, effort: Number(row.effort) > 0 ? Number(row.effort) : DEFAULT_EFFORT,
    notes: String(row.notes || ''),
    actual: completed ? actual : null, completedAt: completed ? completedAt : null,
    // Same field order as planner.js, so an unchanged record compares as unchanged.
    pinned: 'pinned' in row ? Boolean(row.pinned) : Boolean(local?.pinned),
    updatedAt: iso(row.updated_at)
  };
}
const usable = row => row && typeof row.uid === 'string' && row.uid && valid(row.updated_at);
const remoteWins = (remote, local) => !local || Date.parse(remote.updatedAt) >= Date.parse(local.updatedAt);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Merges task rows from the server into state. Returns how many local records changed. */
export function applyRemoteTasks(state, sync, rows) {
  const byUid = new Map(state.tasks.map(task => [task.uid, task]));
  let changed = 0;
  for (const row of rows) {
    if (!usable(row) || !valid(row.due)) continue;
    const local = byUid.get(row.uid);
    const remote = rowToTask(row, local);
    sync.known.tasks[row.uid] = remote.updatedAt;
    if (remoteWins(remote, local) && !same(remote, local)) { byUid.set(row.uid, remote); changed += 1; }
  }
  if (changed) state.tasks = [...byUid.values()].sort((a, b) => new Date(a.due) - new Date(b.due));
  return changed;
}

/** Merges completion/effort/notes rows from the server into state. Returns how many changed. */
export function applyRemoteMeta(state, sync, rows) {
  let changed = 0;
  for (const row of rows) {
    if (!usable(row)) continue;
    const local = state.meta[row.uid];
    const remote = rowToMeta(row, local);
    sync.known.task_meta[row.uid] = remote.updatedAt;
    if (remoteWins(remote, local) && !same(remote, local)) { state.meta[row.uid] = remote; changed += 1; }
  }
  return changed;
}

/** Rows that exist locally in a form the server is not known to have. */
export function pendingRows(state, sync) {
  return {
    tasks: state.tasks.filter(task => sync.known.tasks[task.uid] !== task.updatedAt).map(taskToRow),
    task_meta: Object.entries(state.meta)
      .filter(([uid, entry]) => sync.known.task_meta[uid] !== entry.updatedAt)
      .map(([uid, entry]) => metaToRow(uid, entry))
  };
}

async function pullTable(api, sync, table, columns, apply) {
  const bookmark = sync.cursors[table];
  let after = bookmark ? { at: new Date(Date.parse(bookmark) - OVERLAP_MS).toISOString() } : null;
  let newest = bookmark ? Date.parse(bookmark) : 0;
  for (;;) {
    const rows = (await api.pull(table, columns, after, PAGE_SIZE)) || [];
    apply(rows);
    for (const row of rows) if (valid(row.synced_at)) newest = Math.max(newest, Date.parse(row.synced_at));
    if (newest) sync.cursors[table] = new Date(newest).toISOString();
    if (rows.length < PAGE_SIZE) return;
    const last = rows[rows.length - 1];
    after = { at: last.synced_at, uid: last.uid };
  }
}

async function pushTable(api, sync, table, rows, report) {
  for (let start = 0; start < rows.length; start += PUSH_CHUNK) {
    const chunk = rows.slice(start, start + PUSH_CHUNK);
    await api.upsert(table, chunk);
    for (const row of chunk) sync.known[table][row.uid] = row.updated_at;
    report.pushed += chunk.length;
  }
}

/**
 * One full sync: download what changed, merge it, upload what the server is missing.
 * Mutates `state` and `sync` in place and counts work in `report`, so a caller can save
 * whatever was completed even if the network drops halfway through.
 */
export async function runSync(state, sync, api, report = { pulled: 0, pushed: 0 }, now = () => new Date().toISOString()) {
  const applyTasks = rows => { report.pulled += applyRemoteTasks(state, sync, rows); };
  // "No such column" (HTTP 400): the database predates a newer column. Step down and carry on.
  // The step is not saved, so the full set is tried again the next time the app opens.
  sync.taskTier ||= 0;
  // Never earlier than the record's own stamp, in case this device's clock is behind.
  const later = record => new Date(Math.max(Date.parse(now()), Date.parse(record.updatedAt) + 1)).toISOString();
  // Dates changed while the database could not record "this date was changed" were
  // remembered. Stamp them as changed before the full columns are tried, so this
  // device's copy (the only one that knows) is the one that is sent.
  if (sync.taskTier === 0 && (sync.waitingDates?.length || sync.waitingRepeats?.length || sync.waitingEvents?.length)) {
    const waiting = new Set([...(sync.waitingDates || []), ...(sync.waitingRepeats || []), ...(sync.waitingEvents || [])]);
    state.tasks = state.tasks.map(task => (waiting.has(task.uid) ? { ...task, updatedAt: later(task) } : task));
  }
  for (;;) {
    try { await pullTable(api, sync, 'tasks', TASK_TIERS[sync.taskTier], applyTasks); break; }
    catch (error) {
      if (error?.status !== 400 || sync.taskTier >= TASK_TIERS.length - 1) throw error;
      sync.taskTier += 1;
    }
  }
  const columns = TASK_TIERS[sync.taskTier];
  if (columns.includes('canvas_due')) sync.waitingDates = [];
  if (columns.includes('repeats')) sync.waitingRepeats = [];
  if (columns.includes('ends_at')) sync.waitingEvents = [];
  const applyMeta = rows => { report.pulled += applyRemoteMeta(state, sync, rows); };
  sync.metaTier ||= 0;
  // Pins made while the database could not hold them were remembered. Whenever the full
  // set of columns is about to be tried, stamp those records as changed first, so the copy
  // on this device (the only one that knows about the pin) is the one that wins and is sent.
  if (sync.metaTier === 0 && sync.waitingPins?.length) {
    for (const uid of sync.waitingPins) if (state.meta[uid]) state.meta[uid] = { ...state.meta[uid], updatedAt: later(state.meta[uid]) };
  }
  for (;;) {
    try { await pullTable(api, sync, 'task_meta', META_TIERS[sync.metaTier], applyMeta); break; }
    catch (error) {
      if (error?.status !== 400 || sync.metaTier >= META_TIERS.length - 1) throw error;
      sync.metaTier += 1;
    }
  }
  const metaColumns = META_TIERS[sync.metaTier];
  if (metaColumns.includes('pinned')) sync.waitingPins = [];
  const pending = pendingRows(state, sync);
  if (!columns.includes('section')) {
    // A database that cannot record the section would hand Life items to other devices as
    // Canvas work. Keep them here until it can; they upload on the first sync after that.
    const held = new Set(pending.tasks.filter(row => row.section === 'life').map(row => row.uid));
    pending.tasks = pending.tasks.filter(row => !held.has(row.uid));
    pending.task_meta = pending.task_meta.filter(row => !held.has(row.uid));
    for (const row of pending.tasks) delete row.section;
  }
  if (!columns.includes('source')) for (const row of pending.tasks) delete row.source;
  if (!columns.includes('canvas_due')) {
    sync.waitingDates = [...new Set([...(sync.waitingDates || []), ...pending.tasks.filter(row => row.canvas_due).map(row => row.uid)])];
    for (const row of pending.tasks) delete row.canvas_due;
  }
  // The same for "this repeats": the item itself is sent, and its rhythm follows later.
  if (!columns.includes('repeats')) {
    sync.waitingRepeats = [...new Set([...(sync.waitingRepeats || []), ...pending.tasks.filter(row => row.repeats).map(row => row.uid)])];
    for (const row of pending.tasks) delete row.repeats;
  }
  // And for "this is an event": it travels as a task due at its start until the end time can follow.
  if (!columns.includes('ends_at')) {
    sync.waitingEvents = [...new Set([...(sync.waitingEvents || []), ...pending.tasks.filter(row => row.ends_at).map(row => row.uid)])];
    for (const row of pending.tasks) delete row.ends_at;
  }
  // A database that cannot record pins yet: everything else about a pinned item is sent,
  // and the item is remembered so its pin follows once the database is updated.
  if (!metaColumns.includes('pinned')) {
    sync.waitingPins = [...new Set([...(sync.waitingPins || []), ...pending.task_meta.filter(row => row.pinned).map(row => row.uid)])];
  }
  for (const row of pending.task_meta) for (const column of ['pinned', 'actual_minutes', 'completed_at']) if (!metaColumns.includes(column)) delete row[column];
  await pushTable(api, sync, 'tasks', pending.tasks, report);
  await pushTable(api, sync, 'task_meta', pending.task_meta, report);
  sync.lastSyncedAt = now();
  return report;
}
