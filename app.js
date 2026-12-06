import { parseIcs } from './ics-parser.js';
import {
  DAY_MS, buildWeekPlan, daysUntil, effortOf, isPastDue, learnFactors, listCalendars, mergeImport, migrateState,
  rankByPriority, safeUrl, setCalendarDeleted, setDeleted, updateMeta,
  isComplete as metaComplete, isOverdue as taskOverdue
} from './planner.js';
import { initSync } from './sync-ui.js';
import { courseTime, estimateAccuracy, finished, onTimeRate, streak, weeklyCompletions } from './insights.js';
import { buildReminderCalendar } from './reminders.js';

const STORAGE_KEY = 'canvas-compass-v1';
const PREFS_KEY = 'canvas-compass-prefs';
const VIEWS = ['today', 'assignments', 'insights', 'calendars', 'settings'];
const TIME_CHOICES = [15, 30, 45, 60, 90, 120, 180, 240];
const COLORS = ['#c4432a', '#1f7a63', '#3b6fb0', '#b28026', '#8a57a8', '#5f7d2e'];
const CHEERS = ['Done.', 'Checked off.', 'One less thing.', 'Nice work.', 'Off the list.'];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const $ = selector => document.querySelector(selector);
const state = loadState();
const prefs = loadPrefs();
let installPrompt;
let calendars = [];

function loadState() {
  try { return migrateState(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
  catch { return migrateState(null); }
}
function saveState() { persist(); sync.localChanged(); }
function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    $('#privacyStatus').textContent = 'Not saved · browser storage is full or blocked';
  }
}

// Preferences stay on this device; they are not part of sync.
function loadPrefs() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { saved = {}; }
  return {
    theme: ['light', 'dark'].includes(saved.theme) ? saved.theme : 'auto',
    effects: saved.effects !== false,
    askTime: saved.askTime !== false,
    lead: ['evening', 'day', 'hours'].includes(saved.lead) ? saved.lead : 'evening',
    minutes: [60, 120, 180, 240, 360].includes(saved.minutes) ? saved.minutes : 120
  };
}
function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* not essential */ }
}
function applyTheme() {
  if (prefs.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = prefs.theme;
}
const calm = () => reducedMotion.matches || !prefs.effects;

function activeTasks() { return state.tasks.filter(task => !task.deleted); }
function isComplete(task) { return metaComplete(state.meta, task.uid); }
function effort(task) { return effortOf(state.meta, task.uid); }
function isOverdue(task) { return taskOverdue(task, state.meta); }
function courseColor(course) {
  const courses = [...new Set(state.tasks.map(t => t.course))].sort();
  return COLORS[courses.indexOf(course) % COLORS.length];
}
function formatDue(task) {
  const d = new Date(task.due);
  const days = daysUntil(task.due);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days < 0) return `${-days} day${days === -1 ? '' : 's'} overdue`;
  if (days === 0) return isPastDue(task.due) ? `Was due today · ${time}` : `Today · ${time}`;
  if (days === 1) return `Tomorrow · ${time}`;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function escapeHtml(value = '') {
  return value.replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// --- Tabs -------------------------------------------------------------------------
function showView(name) {
  for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== name;
  for (const tab of document.querySelectorAll('[data-tab]')) {
    if (tab.dataset.tab === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}
let firstRoute = true;
function route() {
  const requested = location.hash.slice(1);
  const name = VIEWS.includes(requested) ? requested : 'today';
  showView(name);
  scrollTo(0, 0);
  document.title = name === 'today' ? 'Canvas Compass' : `${name[0].toUpperCase()}${name.slice(1)} · Canvas Compass`;
  // Tell keyboard and screen-reader users the page changed by moving focus to its heading.
  if (!firstRoute) {
    const heading = document.querySelector(`[data-view="${name}"] h1`);
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }
  firstRoute = false;
}
const hours = minutes => (minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 6) / 10}h`);

// --- Drawing ----------------------------------------------------------------------
function render() {
  const tasks = activeTasks();
  const hasTasks = tasks.length > 0;
  $('#dashboard').hidden = !hasTasks;
  $('#importPanel').hidden = hasTasks;
  renderAssignments();
  renderCalendars();
  renderInsights();
  if (!hasTasks) return;

  const now = Date.now(), nextWeek = now + 7 * DAY_MS;
  const open = tasks.filter(task => !isComplete(task));
  $('#weekCount').textContent = open.filter(task => +new Date(task.due) >= now && +new Date(task.due) <= nextWeek).length;
  $('#overdueCount').textContent = open.filter(isOverdue).length;
  const completed = tasks.filter(isComplete).length;
  $('#completedCount').textContent = completed;
  $('#progressBar').style.width = `${Math.round((completed / tasks.length) * 100)}%`;
  const minutes = open.filter(t => +new Date(t.due) <= nextWeek).reduce((sum, task) => sum + effort(task), 0);
  $('#workload').textContent = minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 6) / 10}h`;
  renderNextMove(open);
  renderWeek(open);
  renderCourses(tasks);
}

function renderNextMove(open) {
  const next = rankByPriority(open, state.meta)[0];
  if (!next) {
    $('#nextMove').innerHTML = '<div class="empty-state"><strong>You’re caught up.</strong><p>No open assignments. Nicely done.</p></div>';
    return;
  }
  const url = safeUrl(next.url);
  $('#nextMove').innerHTML = `
    <div class="course-pill" style="--course:${courseColor(next.course)}">${escapeHtml(next.course)}</div>
    <h3>${escapeHtml(next.title)}</h3>
    <p class="due ${isOverdue(next) ? 'late' : ''}">${formatDue(next)} · about ${effort(next)} min</p>
    <p class="reason">${isOverdue(next) ? 'This is overdue, so it gets first priority.' : daysUntil(next.due) <= 1 ? 'The deadline is close—make progress on this first.' : 'This has the strongest mix of urgency and estimated effort.'}</p>
    <div class="task-actions">
      ${url ? `<a class="secondary-button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Canvas</a>` : ''}
      <button class="primary-button complete-action" data-uid="${escapeHtml(next.uid)}">Mark complete</button>
    </div>`;
}

function renderWeek(open) {
  const factors = learnFactors(state.tasks, state.meta);
  const plan = buildWeekPlan(open, state.meta, Number($('#availableTime').value), Date.now(), factors);
  const dayName = (iso, index) => index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  $('#weekPlan').innerHTML = plan.days.map((day, index) => {
    if (!day.items.length && index > 0) return '';
    const rows = day.items.map(({ task, minutes, late }) =>
      `<div class="plan-row"><span class="plan-dot" style="--course:${courseColor(task.course)}"></span><div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.course)}${late ? ' · <span class="late">after its deadline</span>' : ''}</small></div><b>${minutes} min</b></div>`
    ).join('');
    return `<h3>${dayName(day.date, index)}<span>${hours(day.planned)} of ${hours(day.capacity)}</span></h3>${rows || '<p class="plan-free">Nothing planned. Enjoy it, or get ahead.</p>'}`;
  }).join('');

  const overload = $('#overload');
  overload.hidden = !plan.overloaded;
  if (plan.overloaded) {
    const names = plan.atRisk.slice(0, 3).map(item => `${escapeHtml(item.task.title)} (${hours(item.shortBy)} short)`).join(', ');
    overload.innerHTML = `<strong>This week is overloaded.</strong> ${plural(plan.atRisk.length, 'assignment')} will not fit before the deadline at this pace: ${names}${plan.atRisk.length > 3 ? ', and more' : ''}. Add study time per day, or start with those.`;
  }
  const note = $('#learnedNote');
  const learned = Object.entries(factors.courses).filter(([, factor]) => Math.abs(factor - 1) >= 0.1);
  const times = factor => `${Math.round(factor * 10) / 10}×`;
  const parts = learned.map(([course, factor]) => `${course} takes about ${times(factor)} your estimates`);
  if (Math.abs(factors.overall - 1) >= 0.1) parts.push(`${learned.length ? 'everything else' : 'your work'} takes about ${times(factors.overall)}${learned.length ? '' : ' your estimates'}`);
  note.hidden = !parts.length;
  if (parts.length) note.textContent = `Minutes above are adjusted from the times you recorded: ${parts.join('; ')}.`;
}

// Bars drawn with plain elements: every value is also written out as text.
function bars(rows) {
  const max = Math.max(1, ...rows.map(row => row.value));
  return `<ul class="bars">${rows.map(row => `
    <li>
      <span class="bar-label">${escapeHtml(row.label)}</span>
      <span class="bar-track"><i style="width:${Math.round((row.value / max) * 100)}%"></i>${row.second ? `<i class="second" style="width:${Math.round((row.second / max) * 100)}%"></i>` : ''}</span>
      <span class="bar-value">${escapeHtml(row.text)}</span>
    </li>`).join('')}</ul>`;
}
function renderInsights() {
  const done = finished(state.tasks, state.meta);
  const rate = onTimeRate(state.tasks, state.meta);
  const accuracy = estimateAccuracy(state.tasks, state.meta);
  const totals = accuracy.reduce((sum, row) => ({ estimate: sum.estimate + row.estimate, actual: sum.actual + row.actual }), { estimate: 0, actual: 0 });
  const days = streak(state.tasks, state.meta);
  const stat = (label, value, tone = '') => `<article class="summary-card ${tone}"><span>${label}</span><strong>${value}</strong></article>`;
  $('#insightStats').innerHTML =
    stat('Completed', done.length, 'good') +
    stat('On time', rate.rate === null ? '–' : `${Math.round(rate.rate * 100)}%`) +
    stat('Day streak', days) +
    stat('Actual vs estimate', totals.estimate ? `${Math.round((totals.actual / totals.estimate) * 10) / 10}×` : '–');

  const weeks = weeklyCompletions(state.tasks, state.meta);
  $('#chartWeeks').innerHTML = weeks.some(week => week.count)
    ? `<ol class="columns" aria-label="Assignments finished per week">${weeks.map(week => {
        const max = Math.max(1, ...weeks.map(item => item.count));
        const label = new Date(week.start).toLocaleDateString([], { month: 'short', day: 'numeric' });
        return `<li aria-label="Week of ${label}: ${week.count} finished"><b>${week.count || ''}</b><i style="height:${Math.round((week.count / max) * 100)}%"></i><span>${label}</span></li>`;
      }).join('')}</ol>`
    : '<div class="empty-state"><p>Finish an assignment and this chart starts filling in.</p></div>';

  const courses = courseTime(state.tasks, state.meta);
  $('#chartCourses').innerHTML = courses.length
    ? bars(courses.map(row => ({ label: row.course, value: row.doneMinutes + row.openMinutes, second: row.doneMinutes, text: `${hours(row.doneMinutes)} done · ${hours(row.openMinutes)} open` }))) +
      '<p class="legend"><i class="second"></i> finished <i></i> still open</p>'
    : '<div class="empty-state"><p>Add a Canvas file to see where your time goes.</p></div>';

  $('#chartAccuracy').innerHTML = accuracy.length
    ? bars(accuracy.map(row => ({ label: row.course, value: Math.max(row.estimate, row.actual), second: Math.min(row.estimate, row.actual), text: `planned ${hours(row.estimate)}, took ${hours(row.actual)} (${Math.round(row.ratio * 10) / 10}×)` })))
    : '<div class="empty-state"><p>Nothing recorded yet. When you tick something off, tell the app how long it took.</p></div>';
}

function renderCourses(tasks) {
  const grouped = tasks.reduce((acc, t) => ((acc[t.course] ||= []).push(t), acc), {});
  $('#courseList').innerHTML = Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([course, items]) => {
    const open = items.filter(t => !isComplete(t)).length;
    return `<div class="course-row"><span style="--course:${courseColor(course)}"></span><div><strong>${escapeHtml(course)}</strong><small>${open} open · ${items.length} total</small></div></div>`;
  }).join('');
}

function renderAssignments() {
  if (!state.tasks.length) {
    $('#assignmentList').innerHTML = '<div class="empty-state"><strong>Nothing here yet.</strong><p>Add your Canvas file on the <a href="#calendars">Calendars</a> tab.</p></div>';
    return;
  }
  const query = $('#searchInput').value.toLowerCase();
  const filter = $('#statusFilter').value;
  const tasks = state.tasks.filter(task => {
    if (task.deleted !== (filter === 'removed')) return false;
    const matchesText = `${task.title} ${task.course}`.toLowerCase().includes(query);
    const matchesStatus = filter === 'all' || filter === 'removed' || (filter === 'completed' && isComplete(task)) || (filter === 'overdue' && isOverdue(task)) || (filter === 'open' && !isComplete(task));
    return matchesText && matchesStatus;
  });
  const finishedCount = state.tasks.filter(task => !task.deleted && isComplete(task)).length;
  const hint = filter === 'completed' && tasks.length
    ? '<p class="list-note">Ticked the wrong one? Tap its green tick to put it back on your list.</p>'
    : filter === 'open' && finishedCount && !query
      ? `<p class="list-note"><button type="button" class="link-button" data-show="completed">Show ${plural(finishedCount, 'completed assignment')}</button></p>`
      : '';
  $('#assignmentList').innerHTML = (filter === 'completed' ? hint : '') + (tasks.length ? tasks.map(task => `
    <article class="assignment-row ${isComplete(task) || task.deleted ? 'done' : ''}">
      <button class="check-button" data-complete="${escapeHtml(task.uid)}" ${task.deleted ? 'disabled' : ''} aria-label="${isComplete(task) ? 'Reopen' : 'Complete'} ${escapeHtml(task.title)}">${isComplete(task) ? '✓' : ''}</button>
      <div class="assignment-main" data-edit="${escapeHtml(task.uid)}" role="button" tabindex="0">
        <div class="course-label"><i style="--course:${courseColor(task.course)}"></i>${escapeHtml(task.course)}</div>
        <strong>${escapeHtml(task.title)}</strong>
        <small>${effort(task)} min${state.meta[task.uid]?.notes ? ' · Notes added' : ''}</small>
      </div>
      <div class="assignment-due ${!task.deleted && isOverdue(task) ? 'late' : ''}">${task.deleted ? 'Removed' : formatDue(task)}</div>
    </article>`).join('') : '<div class="empty-state"><strong>No assignments found.</strong><p>Try a different filter or search.</p></div>') + (filter === 'open' ? hint : '');
}

function renderCalendars() {
  calendars = listCalendars(state.tasks);
  $('#calendarList').innerHTML = calendars.length ? calendars.map((calendar, index) => {
    const when = calendar.addedAt
      ? `Added ${new Date(calendar.addedAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
      : 'Earlier imports';
    const courses = calendar.courses.slice(0, 4).join(', ') + (calendar.courses.length > 4 ? ` and ${calendar.courses.length - 4} more` : '');
    const count = calendar.removed
      ? `Removed · ${plural(calendar.total, 'assignment')}`
      : `${plural(calendar.active, 'assignment')}${calendar.active < calendar.total ? ` · ${calendar.total - calendar.active} removed` : ''}`;
    return `
      <article class="calendar-row ${calendar.removed ? 'removed' : ''}">
        <div>
          <strong>${when}</strong>
          <small>${count}</small>
          <small>${escapeHtml(courses)}</small>
        </div>
        <button class="secondary-button ${calendar.removed ? '' : 'danger'}" type="button" data-calendar="${index}">${calendar.removed ? 'Restore' : 'Remove'}</button>
      </article>`;
  }).join('') : '<div class="empty-state"><strong>No files added yet.</strong><p>Choose your Canvas .ics file above to get started.</p></div>';
}

// --- Actions ----------------------------------------------------------------------
async function importFile(file) {
  const text = await file.text();
  const parsed = parseIcs(text);
  if (!parsed.length) { alert('No dated events were found in that file. Make sure it is a Canvas .ics calendar export.'); return; }
  const result = mergeImport(state.tasks, parsed);
  state.tasks = result.tasks;
  saveState();
  render();
  const parts = [];
  if (result.added) parts.push(`Added ${plural(result.added, 'assignment')}.`);
  if (result.updated) parts.push(`Updated ${result.updated}.`);
  if (!result.added && !result.updated) parts.push('Already up to date.');
  if (result.stillRemoved) parts.push(`${result.stillRemoved} stay removed; restore them on the Calendars tab.`);
  toast(parts.join(' '));
}

function toggleCalendar(calendar) {
  const removing = !calendar.removed;
  const changed = setCalendarDeleted(state.tasks, calendar.id, removing);
  saveState();
  render();
  toast(removing
    ? `Removed ${plural(changed, 'assignment')}. Restore the file here whenever you like.`
    : `Restored ${plural(changed, 'assignment')}.`);
}

// A small spray of confetti from a point on screen.
function burst(x, y, count = 12) {
  if (calm()) return;
  const box = document.createElement('div');
  box.className = 'burst';
  box.style.left = `${x}px`; box.style.top = `${y}px`;
  for (let n = 0; n < count; n++) {
    const piece = document.createElement('i');
    const angle = (n / count) * Math.PI * 2 + Math.random() * 0.6;
    const reach = 34 + Math.random() * 46;
    piece.style.setProperty('--dx', `${Math.cos(angle) * reach}px`);
    piece.style.setProperty('--dy', `${Math.sin(angle) * reach - 14}px`);
    piece.style.setProperty('--spin', `${Math.round(Math.random() * 360 - 180)}deg`);
    piece.style.setProperty('--c', COLORS[n % COLORS.length]);
    piece.style.setProperty('--r', n % 2 ? '50%' : '1px');
    piece.style.setProperty('--t', `${520 + Math.round(Math.random() * 260)}ms`);
    box.append(piece);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 900);
}
let toastTimer;
// `undoUid` adds an Undo button that reopens that assignment, for a tick on the wrong row.
function toast(text, undoUid = '') {
  const el = $('#toast');
  el.textContent = text;
  if (undoUid) {
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.textContent = 'Undo';
    undo.dataset.undo = undoUid;
    el.append(' ', undo);
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), undoUid ? 7000 : 3200);
}

let renderTimer;
function toggleComplete(uid, source) {
  const done = !metaComplete(state.meta, uid);
  updateMeta(state.meta, uid, { completed: done });
  saveState();

  // Show the result on the spot, then redraw the lists once the animation has played.
  const row = source?.closest('.assignment-row, .next-move');
  const animate = done && row && !calm();
  if (animate) {
    row.classList.toggle('done', row.matches('.assignment-row'));
    row.classList.add('just-done');
    const check = row.querySelector('.check-button');
    if (check) check.textContent = '✓';
  }
  if (done) {
    const left = activeTasks().filter(task => !isComplete(task)).length;
    const spot = (row?.querySelector('.check-button') || source)?.getBoundingClientRect();
    if (spot) burst(spot.left + spot.width / 2, spot.top + spot.height / 2, left ? 12 : 22);
    if (!left && !calm()) {
      setTimeout(() => burst(innerWidth * 0.3, innerHeight * 0.35, 22), 160);
      setTimeout(() => burst(innerWidth * 0.7, innerHeight * 0.3, 22), 320);
    }
    if (!calm()) navigator.vibrate?.(left ? 12 : [12, 60, 24]);
    toast(left ? `${CHEERS[Math.floor(Math.random() * CHEERS.length)]} ${left} to go.` : 'Everything is done. Enjoy the quiet.', uid);
    if (prefs.askTime) askTime(uid);
  } else {
    hideTimeCard();
    toast('Back on your list.');
  }
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    render();
    if (animate) {
      const count = $('#completedCount');
      count.classList.remove('bump'); void count.offsetWidth; count.classList.add('bump');
    }
  }, animate ? 620 : 0);
}
// After finishing something: one tap to record how long it really took.
let timeCardTimer;
function hideTimeCard() { clearTimeout(timeCardTimer); $('#timeCard').hidden = true; }
function askTime(uid) {
  const estimate = effortOf(state.meta, uid);
  $('#timeChoices').innerHTML = TIME_CHOICES.map(minutes =>
    `<button type="button" class="${minutes === estimate ? 'planned' : ''}" data-took="${minutes}" data-took-uid="${escapeHtml(uid)}" aria-label="${hours(minutes)}${minutes === estimate ? ', what you planned' : ''}">${hours(minutes)}</button>`
  ).join('');
  $('#timeCard').hidden = false;
  clearTimeout(timeCardTimer);
  timeCardTimer = setTimeout(hideTimeCard, 12000);
}
function recordTime(uid, minutes) {
  if (metaComplete(state.meta, uid)) { updateMeta(state.meta, uid, { actual: minutes }); saveState(); render(); }
  hideTimeCard();
  toast('Recorded. Your plans will get more accurate.');
}

async function exportReminders() {
  const open = activeTasks().filter(task => !isComplete(task) && !isPastDue(task.due));
  if (!open.length) { toast('No upcoming deadlines to remind you about.'); return; }
  const text = buildReminderCalendar(open, { lead: prefs.lead });
  const file = new File([text], 'canvas-compass-deadlines.ics', { type: 'text/calendar' });
  // Phones: hand the file to the share sheet, where "Calendar" is one tap. Elsewhere: download it.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Canvas Compass deadlines' }); return; }
    catch (error) { if (error?.name === 'AbortError') return; }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  toast(`Saved ${plural(open.length, 'deadline')}. Open the file to add them to your calendar.`);
}

function openDialog(uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  $('#dialogUid').value = uid; $('#dialogTitle').textContent = task.title;
  $('#effortInput').value = String(effort(task)); $('#notesInput').value = state.meta[uid]?.notes || '';
  $('#removeButton').textContent = task.deleted ? 'Restore to list' : 'Remove from list';
  $('#taskDialog').showModal();
}

// --- Wiring -----------------------------------------------------------------------
applyTheme();
const now = new Date();
$('#todayLabel').textContent = now.toLocaleDateString([], { weekday: 'long' });
$('#todayDate').textContent = now.toLocaleDateString([], { month: 'short', day: 'numeric' });
$('#availableTime').value = String(prefs.minutes);
$('#defaultTime').value = String(prefs.minutes);
$('#themeSelect').value = prefs.theme;
$('#effectsToggle').checked = prefs.effects;
$('#askTimeToggle').checked = prefs.askTime;
$('#leadSelect').value = prefs.lead;

$('#fileInput').addEventListener('change', e => {
  if (e.target.files[0]) importFile(e.target.files[0]);
  e.target.value = ''; // allow choosing the same file name again
});
$('#reimportButton').addEventListener('click', () => $('#fileInput').click());
$('#availableTime').addEventListener('change', render);
$('#defaultTime').addEventListener('change', e => {
  prefs.minutes = Number(e.target.value); savePrefs();
  $('#availableTime').value = e.target.value; render();
});
$('#themeSelect').addEventListener('change', e => { prefs.theme = e.target.value; savePrefs(); applyTheme(); });
$('#effectsToggle').addEventListener('change', e => { prefs.effects = e.target.checked; savePrefs(); });
$('#askTimeToggle').addEventListener('change', e => { prefs.askTime = e.target.checked; savePrefs(); });
$('#leadSelect').addEventListener('change', e => { prefs.lead = e.target.value; savePrefs(); });
$('#remindersButton').addEventListener('click', exportReminders);
$('#timeSkip').addEventListener('click', hideTimeCard);
$('#openSync').addEventListener('click', () => $('#syncButton').click());
$('#searchInput').addEventListener('input', renderAssignments);
$('#statusFilter').addEventListener('change', renderAssignments);
document.addEventListener('click', e => {
  const complete = e.target.closest('[data-complete], .complete-action');
  if (complete) toggleComplete(complete.dataset.complete || complete.dataset.uid, complete);
  const edit = e.target.closest('[data-edit]'); if (edit) openDialog(edit.dataset.edit);
  const undo = e.target.closest('[data-undo]'); if (undo) { if (metaComplete(state.meta, undo.dataset.undo)) toggleComplete(undo.dataset.undo); return; }
  const show = e.target.closest('[data-show]'); if (show) { $('#statusFilter').value = show.dataset.show; renderAssignments(); $('#statusFilter').focus(); return; }
  const took = e.target.closest('[data-took]'); if (took) recordTime(took.dataset.tookUid, Number(took.dataset.took));
  const calendar = e.target.closest('[data-calendar]'); if (calendar) toggleCalendar(calendars[Number(calendar.dataset.calendar)]);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const edit = e.target.closest?.('[data-edit]');
  if (edit) { e.preventDefault(); openDialog(edit.dataset.edit); }
});
$('#taskForm').addEventListener('submit', e => {
  e.preventDefault();
  updateMeta(state.meta, $('#dialogUid').value, {
    effort: Number($('#effortInput').value), notes: $('#notesInput').value.trim()
  });
  saveState(); $('#taskDialog').close(); render();
});
$('#dialogClose').addEventListener('click', () => $('#taskDialog').close());
$('#removeButton').addEventListener('click', () => {
  const task = state.tasks.find(t => t.uid === $('#dialogUid').value);
  if (task) setDeleted(state.tasks, task.uid, !task.deleted);
  saveState(); $('#taskDialog').close(); render();
});
$('#resetButton').addEventListener('click', async () => {
  const question = sync.signedIn()
    ? 'Sign out and remove all assignments and progress from this device? The copy in your sync account is kept.'
    : 'Remove imported assignments and all local progress?';
  if (!confirm(question)) return;
  await sync.forgetDevice();
  localStorage.removeItem(STORAGE_KEY);
  location.hash = '';
  location.reload();
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault(); installPrompt = event; $('#installButton').hidden = false;
});
$('#installButton').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('#installButton').hidden = true;
});
window.addEventListener('hashchange', route);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
route();
render();
const sync = initSync({ state, persist, render });
if ($('#syncButton').hidden) {
  $('#openSync').hidden = true;
  $('#syncSummary').textContent = 'Sync is not set up in this copy of Canvas Compass. Everything stays on this device.';
}
