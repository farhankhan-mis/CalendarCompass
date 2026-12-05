import { parseIcs } from './ics-parser.js';
import {
  DAY_MS, buildPlan, daysUntil, effortOf, isPastDue, mergeImport, migrateState,
  rankByPriority, safeUrl, setDeleted, updateMeta,
  isComplete as metaComplete, isOverdue as taskOverdue
} from './planner.js';
import { initSync } from './sync-ui.js';

const STORAGE_KEY = 'canvas-compass-v1';
const COLORS = ['#5b5bd6', '#0f8a72', '#d66b36', '#9b51a0', '#2878b5', '#bd8b21'];
const $ = selector => document.querySelector(selector);
const state = loadState();
let installPrompt;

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

function render() {
  const hasTasks = state.tasks.length > 0;
  $('#dashboard').hidden = !hasTasks;
  $('#importPanel').hidden = hasTasks;
  if (!hasTasks) return;

  const tasks = activeTasks();
  const now = Date.now(), nextWeek = now + 7 * DAY_MS;
  const open = tasks.filter(task => !isComplete(task));
  $('#weekCount').textContent = open.filter(task => +new Date(task.due) >= now && +new Date(task.due) <= nextWeek).length;
  $('#overdueCount').textContent = open.filter(isOverdue).length;
  $('#completedCount').textContent = tasks.filter(isComplete).length;
  const minutes = open.filter(t => +new Date(t.due) <= nextWeek).reduce((sum, task) => sum + effort(task), 0);
  $('#workload').textContent = minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 6) / 10}h`;
  renderNextMove(open);
  renderPlan(open);
  renderCourses(tasks);
  renderAssignments();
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

function renderPlan(open) {
  const plan = buildPlan(open, state.meta, Number($('#availableTime').value));
  $('#dailyPlan').innerHTML = plan.length ? `<h3>Today's plan</h3>${plan.map(({ task, minutes }) =>
    `<div class="plan-row"><span class="plan-dot" style="--course:${courseColor(task.course)}"></span><div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.course)}</small></div><b>${minutes} min</b></div>`
  ).join('')}` : '';
}

function renderCourses(tasks) {
  const grouped = tasks.reduce((acc, t) => ((acc[t.course] ||= []).push(t), acc), {});
  $('#courseList').innerHTML = Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([course, items]) => {
    const open = items.filter(t => !isComplete(t)).length;
    return `<div class="course-row"><span style="--course:${courseColor(course)}"></span><div><strong>${escapeHtml(course)}</strong><small>${open} open · ${items.length} total</small></div></div>`;
  }).join('');
}

function renderAssignments() {
  const query = $('#searchInput').value.toLowerCase();
  const filter = $('#statusFilter').value;
  const tasks = state.tasks.filter(task => {
    if (task.deleted !== (filter === 'removed')) return false;
    const matchesText = `${task.title} ${task.course}`.toLowerCase().includes(query);
    const matchesStatus = filter === 'all' || filter === 'removed' || (filter === 'completed' && isComplete(task)) || (filter === 'overdue' && isOverdue(task)) || (filter === 'open' && !isComplete(task));
    return matchesText && matchesStatus;
  });
  $('#assignmentList').innerHTML = tasks.length ? tasks.map(task => `
    <article class="assignment-row ${isComplete(task) || task.deleted ? 'done' : ''}">
      <button class="check-button" data-complete="${escapeHtml(task.uid)}" ${task.deleted ? 'disabled' : ''} aria-label="${isComplete(task) ? 'Reopen' : 'Complete'} ${escapeHtml(task.title)}">${isComplete(task) ? '✓' : ''}</button>
      <div class="assignment-main" data-edit="${escapeHtml(task.uid)}" role="button" tabindex="0">
        <div class="course-label"><i style="--course:${courseColor(task.course)}"></i>${escapeHtml(task.course)}</div>
        <strong>${escapeHtml(task.title)}</strong>
        <small>${effort(task)} min${state.meta[task.uid]?.notes ? ' · Notes added' : ''}</small>
      </div>
      <div class="assignment-due ${!task.deleted && isOverdue(task) ? 'late' : ''}">${task.deleted ? 'Removed' : formatDue(task)}</div>
    </article>`).join('') : '<div class="empty-state"><strong>No assignments found.</strong><p>Try a different filter or import an updated file.</p></div>';
}

async function importFile(file) {
  const text = await file.text();
  const parsed = parseIcs(text);
  if (!parsed.length) { alert('No dated events were found in that file. Make sure it is a Canvas .ics calendar export.'); return; }
  state.tasks = mergeImport(state.tasks, parsed).tasks;
  saveState();
  render();
}

function toggleComplete(uid) {
  updateMeta(state.meta, uid, { completed: !metaComplete(state.meta, uid) });
  saveState(); render();
}
function openDialog(uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  $('#dialogUid').value = uid; $('#dialogTitle').textContent = task.title;
  $('#effortInput').value = String(effort(task)); $('#notesInput').value = state.meta[uid]?.notes || '';
  $('#removeButton').textContent = task.deleted ? 'Restore to list' : 'Remove from list';
  $('#taskDialog').showModal();
}

const now = new Date();
$('#todayLabel').textContent = now.toLocaleDateString([], { weekday: 'long' });
$('#todayDate').textContent = now.toLocaleDateString([], { month: 'short', day: 'numeric' });
$('#fileInput').addEventListener('change', e => {
  if (e.target.files[0]) importFile(e.target.files[0]);
  e.target.value = ''; // allow choosing the same file name again
});
$('#reimportButton').addEventListener('click', () => $('#fileInput').click());
$('#availableTime').addEventListener('change', render);
$('#searchInput').addEventListener('input', renderAssignments);
$('#statusFilter').addEventListener('change', renderAssignments);
document.addEventListener('click', e => {
  const complete = e.target.closest('[data-complete], .complete-action');
  if (complete) toggleComplete(complete.dataset.complete || complete.dataset.uid);
  const edit = e.target.closest('[data-edit]'); if (edit) openDialog(edit.dataset.edit);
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
  location.reload();
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault(); installPrompt = event; $('#installButton').hidden = false;
});
$('#installButton').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('#installButton').hidden = true;
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
render();
const sync = initSync({ state, persist, render });
