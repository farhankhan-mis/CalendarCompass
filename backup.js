// Backups: everything on this device saved to one file the person keeps, and brought back
// from it later. Nothing is uploaded. Pure logic: no DOM and no storage, so it runs in the Node tests.

import { hasDate, migrateState } from './planner.js';

const MARK = 'calendar-compass-backup';
export const BACKUP_LIMIT = 5000000; // bytes: far more than any real backup, small enough to read on a phone

/** The text of a backup file for this state. */
export function buildBackup(state, appVersion = '', now = new Date().toISOString()) {
  return JSON.stringify({ kind: MARK, savedAt: now, appVersion, state: { version: state.version, tasks: state.tasks, meta: state.meta } });
}

/** 'calendar-compass-backup-2026-12-07.json' */
export function backupName(now = new Date()) {
  const two = value => String(value).padStart(2, '0');
  return `calendar-compass-backup-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
}

/**
 * Reads a backup file. Returns { state, savedAt, counts: { canvas, life, done } }, where the
 * counts leave out anything that was removed. Throws an Error with a message for the person
 * when the file is not a backup this app made.
 */
export function readBackup(text) {
  if (String(text).length > BACKUP_LIMIT) throw new Error('That file is too large to be a backup from this app.');
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('That file could not be read. Choose a backup file saved from this app; its name starts with “calendar-compass-backup”.'); }
  if (!raw || raw.kind !== MARK || !raw.state || !Array.isArray(raw.state.tasks)) throw new Error('That is not a Calendar Compass backup. Choose a file whose name starts with “calendar-compass-backup”.');
  const state = migrateState(raw.state);
  const kept = state.tasks.filter(task => !task.deleted);
  return {
    state,
    savedAt: Number.isNaN(Date.parse(raw.savedAt)) ? '' : new Date(raw.savedAt).toISOString(),
    counts: {
      canvas: kept.filter(task => task.section === 'canvas').length,
      life: kept.filter(task => task.section === 'life').length,
      done: kept.filter(task => state.meta[task.uid]?.completed).length,
      dated: kept.filter(hasDate).length
    }
  };
}

const sameBut = (a, b) => JSON.stringify({ ...a, updatedAt: '' }) === JSON.stringify({ ...b, updatedAt: '' });

/**
 * Puts a backup's contents back. Everything in the backup returns as it was when the backup
 * was saved; anything added since then stays. What comes back is stamped as changed now, so
 * with sync on it also wins over older copies on other devices.
 * Returns { tasks, meta, restored } and changes neither argument.
 */
export function restoreBackup(state, saved, now = new Date().toISOString()) {
  const tasks = state.tasks.map(task => ({ ...task }));
  const meta = Object.fromEntries(Object.entries(state.meta).map(([uid, entry]) => [uid, { ...entry }]));
  const changed = new Set();
  for (const task of saved.tasks) {
    const index = tasks.findIndex(other => other.uid === task.uid);
    if (index >= 0 && sameBut(tasks[index], task)) continue;
    if (index >= 0) tasks[index] = { ...task, updatedAt: now }; else tasks.push({ ...task, updatedAt: now });
    changed.add(task.uid);
  }
  const known = new Set(tasks.map(task => task.uid));
  for (const [uid, entry] of Object.entries(saved.meta)) {
    if (!known.has(uid) || (meta[uid] && sameBut(meta[uid], entry))) continue;
    meta[uid] = { ...entry, updatedAt: now };
    changed.add(uid);
  }
  return { tasks: tasks.sort((a, b) => new Date(a.due) - new Date(b.due)), meta, restored: changed.size };
}
