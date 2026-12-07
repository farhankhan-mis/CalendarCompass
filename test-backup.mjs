import assert from 'node:assert/strict';
import { addItem, emptyState, setDeleted, updateMeta } from './planner.js';
import { backupName, buildBackup, readBackup, restoreBackup } from './backup.js';

const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-05T10:00:00.000Z', T3 = '2026-12-09T10:00:00.000Z';
const state = emptyState();
const add = (uid, title, extra = {}) => { state.tasks = addItem(state.tasks, { title, due: new Date(2026, 11, 20), ...extra }, uid, T1).tasks; };
add('a', 'Pay rent', { list: 'Bills', repeat: 'monthly' });
add('b', 'Dentist', { due: new Date(2026, 11, 21, 15), ends: new Date(2026, 11, 21, 16) });
add('c', 'Old thing');
state.tasks.push({ uid: 'k', title: 'Essay', course: 'ENGH 101', description: '', url: 'https://canvas.example/x', due: '2026-12-22T04:59:00.000Z', section: 'canvas', source: 'ics:1', canvasDue: '', repeat: '', ends: '', updatedAt: T1, deleted: false });
updateMeta(state.meta, 'a', { effort: 20, notes: 'landlord', pinned: true }, T1);
updateMeta(state.meta, 'c', { completed: true }, T1);

// Saving and reading back gives the same thing.
const text = buildBackup(state, '1.2.0', T2);
const read = readBackup(text);
assert.deepEqual(read.state, state);
assert.equal(read.savedAt, T2);
assert.deepEqual(read.counts, { canvas: 1, life: 3, done: 1, dated: 4 });
assert.equal(backupName(new Date(2026, 11, 7)), 'calendar-compass-backup-2026-12-07.json');

// Files that are not backups are refused with a message, never half read.
assert.throws(() => readBackup('BEGIN:VCALENDAR'), /could not be read/);
assert.throws(() => readBackup('{"tasks":[]}'), /not a Calendar Compass backup/);
assert.throws(() => readBackup(JSON.stringify({ kind: 'calendar-compass-backup', state: {} })), /not a Calendar Compass backup/);
assert.throws(() => readBackup('x'.repeat(5000001)), /too large/);
// A backup with junk inside is cleaned the same way saved data is.
const messy = readBackup(JSON.stringify({ kind: 'calendar-compass-backup', savedAt: 'nonsense', state: { tasks: [{ uid: 'z', title: 'Z', due: '2026-12-20T00:00:00.000Z', url: 'javascript:alert(1)' }, { title: 'no id' }], meta: { z: { effort: -5 } } } }));
assert.deepEqual([messy.state.tasks.length, messy.state.tasks[0].url, messy.savedAt, messy.state.meta.z.effort > 0], [1, '', '', true]);

// Since the backup: one thing removed, one changed, one ticked, one added.
const now = emptyState();
now.tasks = state.tasks.map(task => ({ ...task }));
now.meta = JSON.parse(JSON.stringify(state.meta));
setDeleted(now.tasks, 'a', true, T3);
now.tasks.find(task => task.uid === 'b').title = 'Dentist (moved)';
updateMeta(now.meta, 'k', { completed: true }, T3);
now.tasks = addItem(now.tasks, { title: 'Added later', due: new Date(2026, 11, 25) }, 'new', T3).tasks;
const frozen = JSON.stringify(now);

const back = restoreBackup(now, read.state, '2026-12-10T10:00:00.000Z');
assert.equal(JSON.stringify(now), frozen, 'the current state is not touched');
const find = uid => back.tasks.find(task => task.uid === uid);
assert.deepEqual([find('a').deleted, find('a').updatedAt], [false, '2026-12-10T10:00:00.000Z'], 'what was removed comes back, stamped now so it wins a sync');
assert.equal(find('b').title, 'Dentist');
assert.equal(find('c').updatedAt, T1, 'what did not change is left alone');
assert.equal(find('new').title, 'Added later', 'what was added since stays');
assert.equal(back.meta.k.completed, true, 'the backup held nothing about it, so the later tick stays');
assert.deepEqual([back.meta.a.pinned, back.meta.a.updatedAt, back.meta.c.updatedAt], [true, T1, T1]);
assert.equal(back.restored, 2);
assert.deepEqual(back.tasks.map(task => +new Date(task.due)), [...back.tasks.map(task => +new Date(task.due))].sort((x, y) => x - y));
// Restoring the same backup twice changes nothing the second time.
assert.equal(restoreBackup({ tasks: back.tasks, meta: back.meta }, read.state).restored, 0);
// Onto an empty device, everything arrives.
const fresh = restoreBackup(emptyState(), read.state, T3);
assert.deepEqual([fresh.tasks.length, fresh.restored, fresh.meta.a.notes], [4, 4, 'landlord']);

console.log('Backup tests passed.');
