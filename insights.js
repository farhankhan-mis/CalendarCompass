// Numbers for the Insights tab. Pure functions over the saved state, so they are tested in Node.

import { DEFAULT_EFFORT, LEGACY_TIMESTAMP, hasDate } from './planner.js';

const startOfDay = value => { const date = new Date(value); date.setHours(0, 0, 0, 0); return date; };
// Weeks start on Monday.
const startOfWeek = value => { const date = startOfDay(value); date.setDate(date.getDate() - ((date.getDay() + 6) % 7)); return date; };

/** Finished, not-removed tasks with the moment each was finished (null if unknown). */
export function finished(tasks, meta) {
  const list = [];
  for (const task of tasks) {
    const entry = meta[task.uid];
    if (task.deleted || !entry?.completed) continue;
    // Older records have no completion time; the last change is the best available guess.
    const at = entry.completedAt || (entry.updatedAt && entry.updatedAt !== LEGACY_TIMESTAMP ? entry.updatedAt : null);
    list.push({ task, entry, at });
  }
  return list;
}

/** How many tasks were finished in each of the last `weeks` weeks, oldest first. */
export function weeklyCompletions(tasks, meta, now = Date.now(), weeks = 8) {
  const thisWeek = startOfWeek(now);
  const buckets = Array.from({ length: weeks }, (_, index) => {
    const start = new Date(thisWeek);
    start.setDate(thisWeek.getDate() - 7 * (weeks - 1 - index));
    return { start: start.toISOString(), count: 0 };
  });
  for (const { at } of finished(tasks, meta)) {
    if (!at) continue;
    const week = startOfWeek(at).toISOString();
    const bucket = buckets.find(item => item.start === week);
    if (bucket) bucket.count += 1;
  }
  return buckets;
}

/** Share of finished work that was finished by its deadline. `rate` is null with nothing to judge. */
export function onTimeRate(tasks, meta) {
  let onTime = 0, late = 0;
  for (const { task, at } of finished(tasks, meta)) {
    if (!at || !hasDate(task)) continue; // nothing to be late for
    if (Date.parse(at) <= Date.parse(task.due)) onTime += 1; else late += 1;
  }
  const judged = onTime + late;
  return { onTime, late, rate: judged ? onTime / judged : null };
}

/** Days in a row, ending today or yesterday, on which at least one task was finished. */
export function streak(tasks, meta, now = Date.now()) {
  const days = new Set(finished(tasks, meta).filter(item => item.at).map(item => startOfDay(item.at).getTime()));
  const dayBefore = date => { const earlier = new Date(date); earlier.setDate(earlier.getDate() - 1); return earlier; };
  let day = startOfDay(now);
  if (!days.has(day.getTime())) day = dayBefore(day);
  let count = 0;
  while (days.has(day.getTime())) { count += 1; day = dayBefore(day); }
  return count;
}

/** Per course: minutes finished (actual time where recorded) and minutes still open. */
export function courseTime(tasks, meta) {
  const courses = new Map();
  for (const task of tasks) {
    if (task.deleted) continue;
    const entry = meta[task.uid];
    const row = courses.get(task.course) || { course: task.course, doneMinutes: 0, openMinutes: 0, done: 0, total: 0 };
    const estimate = Number(entry?.effort) || DEFAULT_EFFORT;
    row.total += 1;
    if (entry?.completed) { row.done += 1; row.doneMinutes += entry.actual > 0 ? entry.actual : estimate; }
    else row.openMinutes += estimate;
    courses.set(task.course, row);
  }
  return [...courses.values()].sort((a, b) => (b.doneMinutes + b.openMinutes) - (a.doneMinutes + a.openMinutes));
}

/** Per course: total estimated versus actual minutes for tasks where the real time was recorded. */
export function estimateAccuracy(tasks, meta) {
  const courses = new Map();
  for (const { task, entry } of finished(tasks, meta)) {
    if (!(entry.actual > 0)) continue;
    const row = courses.get(task.course) || { course: task.course, estimate: 0, actual: 0, samples: 0 };
    row.estimate += Number(entry.effort) || DEFAULT_EFFORT;
    row.actual += entry.actual;
    row.samples += 1;
    courses.set(task.course, row);
  }
  return [...courses.values()].map(row => ({ ...row, ratio: row.actual / row.estimate })).sort((a, b) => b.samples - a.samples);
}
