import { parseIcs } from './ics-parser.js';
import {
  DAY_MS, addItem, addNextOccurrence, agenda, applyFocus, changeDue, daysUntil, dropNextOccurrence, findClashes, isEvent, editItem, effortOf, finishedThisWeek, groupByWeek, hasDate,
  isPastDue, isPinned, dayKey, monthGrid, listCalendars, listLists, mergeImport, migrateState, picksProgress, safeUrl,
  removeList, renameList, repeatKind, setCalendarDeleted, setDeleted, splitPastDue, staleImports, updateMeta,
  weekProgress, isComplete as metaComplete, isOverdue as taskOverdue
} from './planner.js';
import { parseQuickAdd, repeatWords } from './quickadd.js';
import { listImports, mergeLifeImport, readCalendarFile, readCsv, readLines, setImportDeleted } from './life-import.js';
import { GUIDES } from './guide.js';
import { BACKUP_LIMIT, backupName, buildBackup, readBackup, restoreBackup } from './backup.js';
import { chartBackdrop, crackOpacity, miniCompass, movingPiece, pieceProgress, pieceSpot, repairCompass, setRepair } from './compass.js';
import { initSync } from './sync-ui.js';
import { connectionMessage } from './supabase-client.js';
import { courseTime, estimateAccuracy, finished, onTimeRate, streak, weeklyCompletions } from './insights.js';
import { buildReminderCalendar } from './reminders.js';
import { COLOR_SETS, palette, readColors, sameColors } from './colors.js';

const STORAGE_KEY = 'canvas-compass-v1';
const PREFS_KEY = 'canvas-compass-prefs';
const APP_VERSION = '1.5.1';
// Each main tab and the pages inside it; the first page is the one a bare link opens.
const ROUTES = { overview: ['home', 'calendar'], canvas: ['plan', 'calendar', 'assignments', 'calendars'], life: ['plan', 'calendar', 'items', 'import'], insights: ['home'], settings: ['home'] };
// Links saved before the app had sections still land somewhere sensible.
const OLD_LINKS = { today: 'canvas', assignments: 'canvas/assignments', calendars: 'canvas/calendars' };
const NAMES = { overview: 'Home', canvas: 'School', life: 'Life', insights: 'Progress', settings: 'Settings' };
const WORDS = { canvas: 'assignment', life: 'item', all: 'item' };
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
    storageWarned = false;
  } catch {
    $('#privacyStatus').textContent = 'Not saved · browser storage is full or blocked';
    // Said once, plainly, with the way out. The status line stays until a save works again.
    if (!storageWarned) { storageWarned = true; setTimeout(() => toast('Your last change could not be saved: this browser’s storage is full or blocked. In Settings, choose “Download a backup” so nothing is lost, then free some space or leave private browsing.', '', 14000)); }
  }
}
let storageWarned = false;

// Preferences stay on this device; they are not part of sync.
function loadPrefs() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { saved = {}; }
  const colors = readColors(saved.colors);
  return {
    theme: ['light', 'dark'].includes(saved.theme) || (saved.theme === 'own' && colors) ? saved.theme : 'auto',
    // The person's own three colors, kept even while they use light or dark.
    colors,
    effects: saved.effects !== false,
    // Off unless asked for. (A new name on purpose: the old one was saved as on for everybody.)
    timeQuestion: saved.timeQuestion === true,
    // Canvas files whose already past due work the person chose to keep.
    keptOld: Array.isArray(saved.keptOld) ? saved.keptOld.filter(id => typeof id === 'string').slice(-50) : [],
    lead: ['evening', 'day', 'hours'].includes(saved.lead) ? saved.lead : 'evening',
    openOn: ['canvas', 'life'].includes(saved.openOn) ? saved.openOn : 'overview',
    // A section can be hidden, but never both.
    showCanvas: saved.showCanvas !== false || saved.showLife === false,
    showLife: saved.showLife !== false,
    introSeen: saved.introSeen === true,
    // What each plan is narrowed to: chosen classes or lists, and "my picks only".
    focus: Object.fromEntries(['all', 'canvas', 'life'].map(scope => [scope, {
      groups: Array.isArray(saved.focus?.[scope]?.groups) ? saved.focus[scope].groups.filter(name => typeof name === 'string') : [],
      picks: saved.focus?.[scope]?.picks === true
    }]))
  };
}
function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* not essential */ }
}
/** Colors the page. `trying` shows a set that has not been chosen yet. */
function applyTheme(trying = null) {
  const root = document.documentElement, own = trying || (prefs.theme === 'own' ? prefs.colors : null), look = own && palette(own);
  for (const name of [...root.style]) if (name.startsWith('--')) root.style.removeProperty(name);
  if (look) for (const [name, value] of Object.entries(look.vars)) root.style.setProperty(name, value);
  if (look) root.dataset.theme = look.dark ? 'dark' : 'light';
  else if (prefs.theme === 'auto') delete root.dataset.theme;
  else root.dataset.theme = prefs.theme;
  // The strip around the page on a phone matches it.
  const strip = look ? own.bg : { light: '#f3eee3', dark: '#0c1522' }[prefs.theme];
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = strip || (meta.media.includes('dark') ? '#0c1522' : '#f3eee3');
}
const calm = () => reducedMotion.matches || !prefs.effects;
/** Lets the stylesheet stop its own movement when effects are off. */
function applyEffects() { document.documentElement.classList.toggle('calm', !prefs.effects); }
let moreOpen = false; // each plan's numbers and filters stay folded away until asked

const shown = section => (section === 'canvas' ? prefs.showCanvas : prefs.showLife);
function activeTasks() { return state.tasks.filter(task => !task.deleted && shown(task.section)); }
/** Tasks for one plan: 'canvas', 'life', or 'all' (every section that is switched on). */
function scoped(scope) { return activeTasks().filter(task => scope === 'all' || task.section === scope); }
function isComplete(task) { return metaComplete(state.meta, task.uid); }
function effort(task) { return effortOf(state.meta, task.uid); }
function isOverdue(task) { return taskOverdue(task, state.meta); }
function courseColor(course) {
  const courses = [...new Set(state.tasks.map(t => t.course))].sort();
  return COLORS[courses.indexOf(course) % COLORS.length];
}
/** "3 – 4 PM", "10 AM – 1:30 PM": short, and without repeating AM or PM when both ends share it. */
function rangeText(start, end) {
  const clock = value => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '');
  const from = clock(start), to = clock(end), half = / ?(AM|PM)$/i;
  return `${half.exec(from)?.[1] === half.exec(to)?.[1] ? from.replace(half, '') : from} – ${to}`;
}
/** The other events an open event overlaps, as a short note, or ''. */
function clashNote(task) {
  if (!isEvent(task) || task.deleted || isComplete(task)) return '';
  const clashes = findClashes(state.tasks.filter(other => shown(other.section)), state.meta, task);
  return clashes.length ? `Clashes with ${clashes[0].task.title}${clashes.length > 1 ? ` and ${clashes.length - 1} more` : ''}` : '';
}
function formatDue(task) {
  if (!hasDate(task)) return 'No day set';
  if (isEvent(task)) {
    const days = daysUntil(task.due), range = rangeText(task.due, task.ends);
    if (isPastDue(task.ends)) return days === 0 ? `Was today · ${range}` : `Was ${shortDay(task.due)} · ${range}`;
    return `${days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(task.due).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · ${range}`;
  }
  const d = new Date(task.due);
  const days = daysUntil(task.due);
  // An item given a date but no time is due by the end of that day: show the day alone.
  const allDay = task.section === 'life' && d.getHours() === 23 && d.getMinutes() === 59;
  const time = allDay ? '' : ` · ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (days < 0) return `${-days} day${days === -1 ? '' : 's'} overdue`;
  if (days === 0) return isPastDue(task.due) ? `Was due today${time}` : `Today${time}`;
  if (days === 1) return `Tomorrow${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}${time}`;
}
function escapeHtml(value = '') {
  return value.replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const shortDay = time => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' });

// --- Pins and focus -----------------------------------------------------------------
const STAR = '<svg class="star" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.8l6.1-.7z"/></svg>';
const starHtml = task => (isPinned(state.meta, task.uid) ? `${STAR}<span class="sr-only">Important: </span>` : '');
const editHtml = task => `<button class="secondary-button small edit-button" type="button" data-edit="${escapeHtml(task.uid)}" aria-label="Edit ${escapeHtml(task.title)}">Edit</button>`;
const longDay = iso => new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const longWhen = iso => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** What a plan's focus buttons stand for: the two sections on the Overview, classes or lists elsewhere. */
const groupOf = scope => task => (scope === 'all' ? task.section : task.course);
const groupLabel = (scope, name) => (scope === 'all' ? NAMES[name] : name);
/** The saved focus for a plan, minus any class or list that no longer exists. */
function focusFor(scope, tasks) {
  const focus = prefs.focus[scope];
  const names = new Set(tasks.map(groupOf(scope)));
  focus.groups = focus.groups.filter(name => names.has(name));
  return focus;
}
function focusBarHtml(scope, tasks, focus, week) {
  const key = groupOf(scope);
  const names = [...new Set(tasks.map(key))].sort((a, b) => (scope === 'all' ? a.localeCompare(b) : a.localeCompare(b)));
  const chips = names.length > 1 ? names.map(name => {
    const open = tasks.some(task => key(task) === name && !isComplete(task));
    return `<button type="button" class="chip ${open ? '' : 'quiet'}" data-focus-group="${escapeHtml(name)}" data-scope="${scope}" aria-pressed="${focus.groups.includes(name)}">${escapeHtml(groupLabel(scope, name))}</button>`;
  }).join('') : '';
  const picks = picksProgress(tasks, state.meta);
  const picksChip = `<button type="button" class="chip picks" data-focus-picks data-scope="${scope}" aria-pressed="${focus.picks}">${STAR}Important only${picks.total ? ` <small>${picks.done} of ${picks.total} done</small>` : ''}</button>`;
  const active = focus.groups.length > 0 || focus.picks;
  let line = '';
  if (focus.picks && !picks.total) {
    line = 'Nothing is marked important yet. Choose Edit beside anything, then tick “This is important”.';
  } else if (active) {
    const mine = weekProgress(applyFocus(tasks, state.meta, focus, key), state.meta);
    const what = [...focus.groups.map(name => groupLabel(scope, name)), ...(focus.picks ? ['important'] : [])].join(', ');
    line = `<strong>${escapeHtml(what[0].toUpperCase() + what.slice(1))}:</strong> ${mine.total ? `${mine.done} of ${mine.total} done this week` : 'nothing due this week'}.`
      + (week.total ? ` The compass counts all ${plural(week.total, WORDS[scope])} due this week.` : '');
  }
  return `<section class="focus-bar" aria-label="Choose what this plan shows">
      <div class="chips"><span class="eyebrow">Show</span>${chips}${picksChip}${active ? `<button type="button" class="link-button" data-focus-clear data-scope="${scope}">Clear</button>` : ''}</div>
      ${line ? `<p class="focus-line" role="status">${line}</p>` : ''}
    </section>`;
}
/** Everything ticked off since Monday, folded away. Tapping a green tick puts it back. */
function finishedHtml(tasks, scope) {
  const done = finishedThisWeek(tasks, state.meta);
  return done.length ? foldHtml(`done-${scope}`, 'Finished this week', done.length, `<p class="list-note">Ticked the wrong one? Tap its green tick to put it back.</p>${done.map(taskRow).join('')}`) : '';
}
// Folded parts of a list, by name, so one that was opened stays open when the list is redrawn.
const unfolded = new Set();
const foldHtml = (key, title, count, body) => `<details class="finished-group" data-fold="${key}" ${unfolded.has(key) ? 'open' : ''}><summary>${title}<span>${count}</span></summary>${body}</details>`;

// --- Tabs -------------------------------------------------------------------------
function currentRoute() {
  const raw = location.hash.slice(1);
  let [view, page] = (OLD_LINKS[raw] || raw || prefs.openOn).split('/');
  if (!ROUTES[view] || ((view === 'canvas' || view === 'life') && !shown(view))) view = 'overview';
  if (!ROUTES[view].includes(page)) page = ROUTES[view][0];
  return { view, page };
}
function showView({ view, page }) {
  for (const el of document.querySelectorAll('[data-view]')) el.hidden = el.dataset.view !== view;
  for (const el of document.querySelectorAll(`[data-view="${view}"] [data-sub]`)) el.hidden = el.dataset.sub !== page;
  const mark = (el, on) => (on ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current'));
  for (const tab of document.querySelectorAll('[data-tab]')) mark(tab, tab.dataset.tab === view);
  for (const tab of document.querySelectorAll('[data-subtab]')) mark(tab, tab.dataset.subtab === `${view}/${page}`);
}
let lastRoute = '';
/** Shows the page named in the address. `blended` means the browser is already fading the old page into it. */
function route(blended = false) {
  const next = currentRoute();
  showView(next);
  const key = `${next.view}/${next.page}`;
  document.title = next.view === 'overview' ? 'Calendar Compass' : `${NAMES[next.view]} · Calendar Compass`;
  if (key === lastRoute) return;
  for (const el of document.querySelectorAll('.enter-soft')) el.classList.remove('enter-soft');
  if (lastRoute && !calm() && !blended) {
    const viewEl = document.querySelector(`[data-view="${next.view}"]`);
    (lastRoute.split('/')[0] !== next.view ? viewEl : viewEl.querySelector(`[data-sub="${next.page}"]`) || viewEl).classList.add('enter-soft');
  }
  // Tell keyboard and screen-reader users the page changed by moving focus to its heading.
  if (lastRoute) {
    scrollTo(0, 0);
    const heading = document.querySelector(`[data-view="${next.view}"] h1`);
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }
  lastRoute = key;
}
/** Redraws only what the open page shows. Every other page was drawn when its data last changed. */
function renderPage() {
  const { view, page } = currentRoute(), scope = view === 'overview' ? 'all' : view;
  if (view === 'settings') return;
  if (view === 'insights') renderInsights();
  else if (page === 'calendar') renderCalendar(scope);
  else if (page === 'home' || page === 'plan') renderPlan(scope);
  else if (page === 'assignments' || page === 'items') renderList(scope);
}
/** A page change: blends the old page straight into the new one, with no blank moment between. */
function changePage() {
  const blend = !calm() && lastRoute && document.startViewTransition && !document.hidden && !document.querySelector('dialog[open]');
  if (!blend) { route(); renderPage(); return; }
  const change = document.startViewTransition(() => { route(true); renderPage(); });
  // A quick second tap cuts the first blend short, which is fine.
  change.ready.catch(() => {});
  change.finished.catch(() => {});
}
/** Hides the tabs, cards and choices of a section that is switched off. */
function applySections() {
  for (const section of ['canvas', 'life']) {
    const on = shown(section);
    document.querySelector(`[data-tab="${section}"]`).hidden = !on;
    document.querySelector(`[data-section-card="${section}"]`).hidden = !on;
    for (const option of document.querySelectorAll(`#openOnSelect option[value="${section}"], #insightScope option[value="${section}"]`)) {
      option.hidden = !on; option.disabled = !on;
    }
  }
  // What gets added goes into Life, so with Life off there is nothing to add to.
  for (const button of document.querySelectorAll('[data-add-item]')) button.hidden = !shown('life');
  const both = prefs.showCanvas && prefs.showLife;
  $('#insightScopeField').hidden = !both;
  if (!both) $('#insightScope').value = 'all';
}
const hours = minutes => (minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 6) / 10}h`);

// --- Drawing ----------------------------------------------------------------------
function render() {
  applySections();
  route();
  $('#welcome').hidden = scoped('all').length > 0;
  $('#importPanel').hidden = scoped('canvas').length > 0;
  $('#lifeEmpty').hidden = scoped('life').length > 0;
  for (const scope of ['all', 'canvas', 'life']) renderPlan(scope);
  renderList('canvas');
  renderList('life');
  renderCalendars();
  renderOldWork();
  renderImports();
  for (const scope of Object.keys(CAL_IDS)) renderCalendar(scope);
  renderInsights();
}

// This week's compass: in pieces on Monday, mended piece by piece as things get ticked off.
const lastRepair = {};
function weekBandHtml(scope, week, fraction) {
  const word = WORDS[scope];
  const left = week.total - week.done;
  const title = !week.total ? 'Nothing due this week'
    : left ? `<strong>${week.done}</strong> of <strong>${week.total}</strong> done this week`
    : `All <strong>${week.total}</strong> done this week`;
  const copy = !week.total ? 'Your compass is in one piece. Anything dated this week will appear here.'
    : left ? `${plural(left, word)} to go. Each one you finish mends the compass a little more.`
    : 'Compass repaired. A new week starts on Monday.';
  const label = week.total ? `${week.done} of ${plural(week.total, word)} done this week` : 'Nothing due this week';
  return `<section class="week-band" aria-label="This week">
      <div class="week-compass">${repairCompass(fraction, label)}</div>
      <div>
        <p class="eyebrow">${shortDay(week.start)} to ${shortDay(week.end - 1)}</p>
        <h2>${title}</h2>
        <p class="view-copy">${copy}</p>
      </div>
    </section>`;
}
/** Draws the compass where it was, then lets it move to where it is now. */
function mendCompass(root, scope, week) {
  const fraction = week.total ? week.done / week.total : 1;
  // A plan on a page that is not showing keeps its old picture in mind, so the repair
  // plays when the page is next opened instead of happening out of sight.
  if (root.closest('[hidden]') && !calm()) { lastRepair[scope] ??= fraction; return; }
  const from = calm() ? fraction : lastRepair[scope] ?? fraction;
  lastRepair[scope] = fraction;
  if (from === fraction) return;
  const svg = root.querySelector('.repair');
  setRepair(svg, from);
  const finishing = fraction === 1 && week.total > 0;
  const play = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (svg.isConnected) hitCompass(svg, from, fraction);
  }));
  // The last piece is worth watching: bring the compass into view first, then finish it.
  if (finishing) glideTo(root.querySelector('.week-band'), play); else play();
}
const SPARKS = ['#ffd978', '#fff3c4', '#d9ac52', '#ffffff', '#f0a13c'];
/**
 * Moves a drawn compass from one point of its repair to another. When the last piece of the week
 * lands: a jolt, sparks, a ring of light, and the needle kicked round.
 */
function hitCompass(svg, from, to) {
  const landed = [...svg.querySelectorAll('[data-piece]')].filter(el => pieceProgress(from, Number(el.dataset.piece)) < 1 && pieceProgress(to, Number(el.dataset.piece)) === 1);
  const sealed = [...svg.querySelectorAll('[data-crack]')].filter(el => crackOpacity(from, Number(el.dataset.crack)) > 0 && crackOpacity(to, Number(el.dataset.crack)) === 0);
  setRepair(svg, to);
  // A piece slides home quietly; the show is saved for the finished week.
  if (to < 1 || to <= from || calm()) return;
  for (const el of landed) el.classList.add('seated');
  for (const el of sealed) el.classList.add('sealing');
  svg.classList.remove('hit');
  void svg.getBoundingClientRect(); // so the jolt plays again on a second tick straight after the first
  svg.classList.add('hit');
  const box = svg.getBoundingClientRect(), spot = pieceSpot(movingPiece(to));
  burst(box.left + box.width * spot.x, box.top + box.height * spot.y, 16, SPARKS, Math.max(.45, box.width / 240));
  setTimeout(() => {
    svg.classList.remove('hit');
    for (const el of [...landed, ...sealed]) el.classList.remove('seated', 'sealing');
  }, 1300);
  svg.classList.add('mended');
  setTimeout(() => { if (svg.isConnected) { const now = svg.getBoundingClientRect(); burst(now.left + now.width / 2, now.top + now.height / 2, 34, undefined, 1.7); } }, 1500);
}
/** Scrolls smoothly until `el` is in view, then calls `then` once the page has stopped moving. */
function glideTo(el, then) {
  const box = el.getBoundingClientRect();
  if (box.top >= 0 && box.bottom <= innerHeight) { then(); return; }
  let waiting = true;
  const go = () => { if (!waiting) return; waiting = false; removeEventListener('scrollend', go); then(); };
  addEventListener('scrollend', go, { once: true });
  setTimeout(go, 1100); // for browsers that do not announce the end of a scroll
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/** One plan: the week's compass, what to do first, then everything else once, by when it is due. */
function renderPlan(scope) {
  const root = $(`#plan${scope[0].toUpperCase()}${scope.slice(1)}`);
  const tasks = scoped(scope);
  root.hidden = !tasks.length;
  if (!tasks.length) { root.innerHTML = ''; return; }

  const now = Date.now();
  const open = tasks.filter(task => !isComplete(task));
  const dueSoon = open.filter(task => +new Date(task.due) >= now && +new Date(task.due) <= now + 7 * DAY_MS);
  const completed = tasks.length - open.length;
  const week = weekProgress(tasks, state.meta, now);
  // The focus buttons narrow the list. The compass and the numbers do not change.
  const focus = focusFor(scope, tasks);
  const focused = focus.groups.length > 0 || focus.picks;
  const inView = applyFocus(tasks, state.meta, focus, groupOf(scope));
  const openInView = inView.filter(task => !isComplete(task));
  root.innerHTML = `
    ${weekBandHtml(scope, week, week.total ? week.done / week.total : 1)}
    <details class="plan-more" ${moreOpen ? 'open' : ''}><summary>Numbers and filters${focused ? ' <b>Showing part of the list</b>' : ''}</summary>
    ${focusBarHtml(scope, tasks, focus, week)}
    <div class="summary-grid">
      <article class="summary-card"><span>Due in the next 7 days</span><strong>${dueSoon.length}</strong></article>
      <article class="summary-card good">
        <span>Finished</span><strong class="completed-count">${completed}</strong>
        <div class="progress" role="img" aria-label="${Math.round((completed / tasks.length) * 100)} percent finished"><i style="width:${Math.round((completed / tasks.length) * 100)}%"></i></div>
      </article>
      <article class="summary-card warning"><span>Overdue</span><strong>${open.filter(isOverdue).length}</strong></article>
    </div>
    </details>
    <div class="workspace-grid">
      <section class="panel focus-panel">
        <div class="heading-mark">${miniCompass(open.length > 0)}<h2>Do this first</h2></div>
        ${todoHtml(openInView, scope, focused)}
        ${finishedHtml(inView, scope)}
      </section>
      <aside class="panel course-panel">${scope === 'all' ? sectionsHtml() : groupsHtml(tasks, scope)}</aside>
    </div>`;
  root.querySelector('.plan-more')?.addEventListener('toggle', e => { moreOpen = e.target.open; });
  mendCompass(root, scope, week);
}

const HEADINGS = { overdue: 'Overdue', today: 'Today', tomorrow: 'Tomorrow', week: 'Later this week', nextweek: 'Next week', later: 'Later', anytime: 'Any time' };
const FOLD_AFTER = 8; // a long heading shows this many, with the rest one tap away
/** The first thing to do on a card of its own, then everything else under when it is due. Nothing appears twice. */
function todoHtml(open, scope, focused) {
  const groups = agenda(open, state.meta);
  const first = groups[0]?.tasks.shift();
  if (!first) return `<div class="next-move"><div class="empty-state">${miniCompass()}<strong>${focused ? 'Nothing open in this view.' : 'Nothing to do right now.'}</strong><p>${focused ? 'Open “Numbers and filters” and choose Clear to see everything again.' : 'You’re all caught up. Nicely done.'}</p></div></div>`;
  const url = safeUrl(first.url), clash = clashNote(first);
  const rest = groups.filter(group => group.tasks.length).map(({ kind, tasks }) => {
    const rows = tasks.map(taskRow);
    if (kind === 'later') return foldHtml(`later-${scope}`, HEADINGS.later, tasks.length, rows.join(''));
    const extra = rows.length > FOLD_AFTER + 2 ? foldHtml(`${kind}-${scope}`, 'Show the rest', rows.length - FOLD_AFTER, rows.splice(FOLD_AFTER).join('')) : '';
    return `<h3 class="week-heading ${kind === 'overdue' ? 'late' : ''}">${HEADINGS[kind]}<span>${tasks.length}</span></h3>${rows.join('')}${extra}`;
  }).join('');
  return `<div class="next-move">
      <h3>${starHtml(first)}${escapeHtml(first.title)}</h3>
      <p class="due"><i class="list-dot" style="--course:${courseColor(first.course)}"></i>${escapeHtml(first.course)} · <span class="${isOverdue(first) ? 'late' : ''}">${formatDue(first)}</span>${clash ? ` · <span class="late">${escapeHtml(clash)}</span>` : ''}</p>
      <div class="task-actions">
        <button class="primary-button complete-action" type="button" data-uid="${escapeHtml(first.uid)}"><i class="ring" aria-hidden="true"></i>Mark as done</button>
        ${url ? `<a class="secondary-button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Canvas</a>` : ''}
        ${editHtml(first).replace(' small', '')}
      </div>
    </div>
    ${rest ? `<div class="todo-rest"><h2>Then</h2>${rest}</div>` : ''}`;
}

/** Overview only: a card for each section, leading into it. */
function sectionsHtml() {
  const card = section => {
    if (!shown(section)) return '';
    const tasks = scoped(section), open = tasks.filter(task => !isComplete(task));
    const next = agenda(open, state.meta)[0]?.tasks[0];
    const detail = !tasks.length ? (section === 'canvas' ? 'Add your Canvas file to begin.' : 'Nothing added yet.')
      : next ? `Next: ${escapeHtml(next.title)}` : 'All caught up.';
    return `<a class="section-card" href="#${section}">
      <span class="eyebrow">${NAMES[section]}</span>
      <strong>${open.length} to do</strong>
      <small>${detail}</small>
      <span class="section-go" aria-hidden="true">Open →</span>
    </a>`;
  };
  return `<div class="panel-heading"><h2>See just one part</h2></div>${card('canvas')}${card('life')}`;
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
  const all = scoped($('#insightScope').value);
  const done = finished(all, state.meta);
  const rate = onTimeRate(all, state.meta);
  const accuracy = estimateAccuracy(all, state.meta);
  const totals = accuracy.reduce((sum, row) => ({ estimate: sum.estimate + row.estimate, actual: sum.actual + row.actual }), { estimate: 0, actual: 0 });
  const days = streak(all, state.meta);
  const stat = (label, value, tone = '') => `<article class="summary-card ${tone}"><span>${label}</span><strong>${value}</strong></article>`;
  $('#insightStats').innerHTML =
    stat('Finished in all', done.length, 'good') +
    stat('On time', rate.rate === null ? '–' : `${Math.round(rate.rate * 100)}%`) +
    stat('Days in a row', days) +
    (prefs.timeQuestion ? stat('Real time vs your guess', totals.estimate ? `${Math.round((totals.actual / totals.estimate) * 10) / 10}×` : '–') : '');
  // The two charts about hours only mean something to people who record how long things take.
  for (const panel of document.querySelectorAll('[data-timing]')) panel.hidden = !prefs.timeQuestion;

  const weeks = weeklyCompletions(all, state.meta);
  $('#chartWeeks').innerHTML = weeks.some(week => week.count)
    ? `<ol class="columns" aria-label="Finished per week">${weeks.map(week => {
        const max = Math.max(1, ...weeks.map(item => item.count));
        const label = new Date(week.start).toLocaleDateString([], { month: 'numeric', day: 'numeric' });
        return `<li aria-label="Week of ${label}: ${week.count} finished"><b>${week.count || ''}</b><i style="height:${Math.round((week.count / max) * 100)}%"></i><span>${label}</span></li>`;
      }).join('')}</ol>`
    : '<div class="empty-state"><p>Finish something and this chart starts filling in.</p></div>';

  const courses = courseTime(all, state.meta);
  $('#chartCourses').innerHTML = courses.length
    ? bars(courses.map(row => ({ label: row.course, value: row.doneMinutes + row.openMinutes, second: row.doneMinutes, text: `${hours(row.doneMinutes)} done · ${hours(row.openMinutes)} open` }))) +
      '<p class="legend"><i class="second"></i> finished <i></i> still open</p>'
    : '<div class="empty-state"><p>Add something to see where your time goes.</p></div>';

  $('#chartAccuracy').innerHTML = accuracy.length
    ? bars(accuracy.map(row => ({ label: row.course, value: Math.max(row.estimate, row.actual), second: Math.min(row.estimate, row.actual), text: `planned ${hours(row.estimate)}, took ${hours(row.actual)} (${Math.round(row.ratio * 10) / 10}×)` })))
    : '<div class="empty-state"><p>Nothing recorded yet. When you tick something off, tell the app how long it took.</p></div>';
}

function groupsHtml(tasks, scope) {
  const grouped = tasks.reduce((acc, t) => ((acc[t.course] ||= []).push(t), acc), {});
  const rows = Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([course, items]) => {
    const open = items.filter(t => !isComplete(t)).length;
    return `<button type="button" class="course-row" data-open-group="${escapeHtml(course)}" data-section="${scope}" aria-label="${escapeHtml(course)}: ${open} to do. Show them all."><span style="--course:${courseColor(course)}"></span><div><strong>${escapeHtml(course)}</strong><small>${open ? `${open} to do` : 'All done'}</small></div><i class="row-go" aria-hidden="true">→</i></button>`;
  }).join('');
  return `<div class="panel-heading"><h2>${scope === 'canvas' ? 'Your classes' : 'Your lists'}</h2></div><div class="course-list">${rows}</div>`;
}

const rowWhen = task => task.deleted ? 'Removed' : isComplete(task) ? (state.meta[task.uid].completedAt ? `Finished ${longDay(state.meta[task.uid].completedAt)}` : 'Finished') : formatDue(task);
/** One task as a row, the same everywhere: a tick circle, its name, where it belongs and when, and an Edit button. */
const taskRow = task => {
  const clash = clashNote(task), entry = state.meta[task.uid];
  const extras = [
    repeatKind(task) ? `repeats ${repeatWords(repeatKind(task))}` : '',
    entry?.notes ? 'has notes' : '',
    isComplete(task) && entry?.actual ? `took ${hours(entry.actual)}` : '',
    task.canvasDue && !task.deleted ? `<span class="changed">you changed the date; Canvas says ${shortDay(task.canvasDue)}</span>` : '',
    clash ? `<span class="late">${escapeHtml(clash)}</span>` : ''
  ].filter(Boolean).map(text => ` · ${text}`).join('');
  return `
    <article class="assignment-row ${isComplete(task) || task.deleted ? 'done' : ''}">
      <button class="check-button" type="button" data-complete="${escapeHtml(task.uid)}" ${task.deleted ? 'disabled' : ''} aria-label="${isComplete(task) ? 'Put back' : 'Mark as done:'} ${escapeHtml(task.title)}">${isComplete(task) ? '✓' : ''}</button>
      <div class="assignment-main" ${task.deleted ? '' : `data-edit="${escapeHtml(task.uid)}"`}>
        <strong>${starHtml(task)}${escapeHtml(task.title)}</strong>
        <small><i class="list-dot" style="--course:${courseColor(task.course)}"></i>${escapeHtml(task.course)} · <span class="when ${!task.deleted && isOverdue(task) ? 'late' : ''}">${rowWhen(task)}</span>${extras}</small>
      </div>
      ${task.deleted ? `<button class="secondary-button small" type="button" data-restore="${escapeHtml(task.uid)}" aria-label="Restore ${escapeHtml(task.title)}">Restore</button>` : editHtml(task)}
    </article>`;
};

function renderList(section) {
  const word = WORDS[section];
  const mine = state.tasks.filter(task => task.section === section);
  const list = $(`#${section}List`);
  if (!mine.length) {
    list.innerHTML = section === 'canvas'
      ? '<div class="empty-state"><strong>Nothing here yet.</strong><p>Add your Canvas file on the <a href="#canvas/calendars">Canvas file</a> page.</p></div>'
      : '<div class="empty-state"><strong>Nothing here yet.</strong><p>Choose “Add something” above to begin.</p></div>';
    return;
  }
  const query = $(`#${section}Search`).value.toLowerCase();
  const filter = $(`#${section}Filter`).value;
  // The class (or list) chooser: rebuilt each time, keeping the choice while it still exists.
  const names = [...new Set(mine.filter(task => !task.deleted).map(task => task.course))].sort();
  if (!names.includes(listGroup[section])) listGroup[section] = '';
  $(`#${section}Group`).innerHTML = `<option value="">All ${section === 'canvas' ? 'classes' : 'lists'}</option>` +
    names.map(name => `<option value="${escapeHtml(name)}" ${name === listGroup[section] ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');
  const tasks = mine.filter(task => {
    if (task.deleted !== (filter === 'removed')) return false;
    if (listGroup[section] && task.course !== listGroup[section]) return false;
    const matchesText = `${task.title} ${task.course}`.toLowerCase().includes(query);
    const matchesStatus = filter === 'all' || filter === 'removed' || (filter === 'completed' && isComplete(task)) || (filter === 'overdue' && isOverdue(task)) || (filter === 'open' && !isComplete(task));
    return matchesText && matchesStatus;
  });
  const finishedCount = mine.filter(task => !task.deleted && isComplete(task)).length;
  const hint = filter === 'completed' && tasks.length
    ? '<p class="list-note">Ticked the wrong one? Tap its green tick to put it back.</p>'
    : filter === 'open' && finishedCount && !query
      ? `<p class="list-note"><button type="button" class="link-button" data-show="completed" data-show-in="${section}">Show ${plural(finishedCount, `finished ${word}`)}</button></p>`
      : '';
  const row = taskRow;
  // Removed and Completed are plain lists. Everything else sits under week headings,
  // Monday to Sunday, matching the week the compass counts.
  const heading = group => {
    const range = group.start ? `${shortDay(group.start)} to ${shortDay(group.end - 1)}` : '';
    const count = `<span>${plural(group.tasks.length, word)}</span>`;
    if (group.kind === 'overdue') return `<h3 class="week-heading late">Overdue${count}</h3>`;
    if (group.kind === 'week') return `<h3 class="week-heading">Due this week · ${range}${count}</h3>`;
    if (group.kind === 'later') return `<h3 class="week-heading">Due ${range}${count}</h3>`;
    return `<h3 class="week-heading">No date${count}</h3>`;
  };
  const grouped = () => groupByWeek(tasks, state.meta).map(group => group.kind === 'done'
    ? foldHtml(`finished-${section}`, 'Finished', plural(group.tasks.length, word), `<p class="list-note">Tap a green tick to put that ${word} back on your list.</p>${group.tasks.map(row).join('')}`)
    : heading(group) + group.tasks.map(row).join('')).join('');
  const body = !tasks.length ? `<div class="empty-state"><strong>No ${word}s found.</strong><p>Try a different filter or search.</p></div>`
    : filter === 'removed' || filter === 'completed' ? tasks.map(row).join('') : grouped();
  list.innerHTML = (filter === 'completed' ? hint : '') + body + (filter === 'open' ? hint : '');
}
const listGroup = { canvas: '', life: '' };
/** From a plan: open the list page showing everything in one class or list. */
function openGroup(section, name) {
  listGroup[section] = name;
  $(`#${section}Filter`).value = 'all';
  $(`#${section}Search`).value = '';
  location.hash = `#${section}/${section === 'canvas' ? 'assignments' : 'items'}`;
  renderList(section);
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
  if (file.size > 10000000) { toast('That file is too large to be a Canvas calendar. Download the .ics file from Canvas again and choose that one.', '', 9000); return; }
  const text = await file.text();
  const parsed = parseIcs(text);
  if (!parsed.length) { toast('No dated entries were found in that file. Choose the .ics file downloaded from Canvas. The steps are under School, Canvas file, “Show me the steps”.', '', 11000); return; }
  const { keep, past } = splitPastDue(parsed, state.tasks), source = new Date().toISOString();
  const result = mergeImport(state.tasks, keep, source);
  leftOut = past.length ? { items: past, source } : null;
  state.tasks = result.tasks;
  saveState();
  render();
  const parts = [];
  if (result.added) parts.push(`Added ${plural(result.added, 'assignment')}.`);
  if (result.updated) parts.push(`Updated ${result.updated}.`);
  if (!result.added && !result.updated) parts.push(keep.length ? 'Already up to date.' : 'Nothing new was found.');
  if (past.length) parts.push(`Left out ${past.length} already past due.`);
  if (result.stillRemoved) parts.push(`${plural(result.stillRemoved, 'assignment')} you removed stayed off your list.`);
  if (result.moved.length) {
    const first = result.moved[0];
    parts.push(`${result.moved.length === 1 ? 'A date you changed has moved in Canvas' : `${result.moved.length} dates you changed have moved in Canvas`}: ${first.title} is now due ${longWhen(first.due)}${result.moved.length > 1 ? ', and more' : ''}.`);
  }
  toast(parts.join(' '), '', result.moved.length ? 12000 : 6000);
}

// --- Work that was already past due when its Canvas file came in ---------------------------
let leftOut = null; // what the last file added was read without: { items, source }
const staleWork = () => (prefs.showCanvas ? staleImports(state.tasks, state.meta, prefs.keptOld) : []);
/** Says what an import left out, or offers to clear the old work an earlier version brought in. */
function renderOldWork() {
  const stale = leftOut ? [] : staleWork();
  const one = (leftOut?.items || stale).length === 1;
  const html = leftOut ? `<h2>Left out ${plural(leftOut.items.length, 'old assignment')}</h2>
      <p>${one ? 'It was' : 'They were'} due before today. Canvas does not say what you already handed in, so your list starts from today.</p>
      <div class="button-row"><button class="primary-button" type="button" data-old="ok">OK</button><button class="secondary-button" type="button" data-old="add">Add ${one ? 'it' : 'them'} anyway</button></div>`
    : stale.length ? `<h2>Clear ${plural(stale.length, 'old assignment')}?</h2>
      <p>${one ? 'It was' : 'They were'} already past due on the day you added your Canvas file. Canvas does not say what you handed in, so ${one ? 'it shows' : 'they show'} as overdue even if ${one ? 'it is' : 'they are'} done.</p>
      <div class="button-row"><button class="primary-button" type="button" data-old="clear">Clear ${one ? 'it' : 'them'}</button><button class="secondary-button" type="button" data-old="keep">Keep ${one ? 'it' : 'them'}</button></div>` : '';
  for (const box of document.querySelectorAll('[data-old-work]')) { box.hidden = !html; box.innerHTML = html; }
}
function oldWorkAction(act) {
  if (act === 'add' && leftOut) {
    const result = mergeImport(state.tasks, leftOut.items, new Date().toISOString(), leftOut.source);
    state.tasks = result.tasks;
    prefs.keptOld.push(leftOut.source); // asked for, so never offered for clearing
    savePrefs();
    saveState();
    toast(`Added ${plural(result.added, 'old assignment')}.`);
  } else if (act === 'clear') {
    const uids = staleWork().map(task => task.uid);
    const put = deleted => { for (const uid of uids) setDeleted(state.tasks, uid, deleted); saveState(); render(); };
    put(true);
    toast(`Cleared ${plural(uids.length, 'old assignment')}. Anything you still need is under All work, with the filter set to Removed.`, () => { put(false); toast('They are back.'); }, 12000);
  } else if (act === 'keep') {
    prefs.keptOld.push(...new Set(staleWork().map(task => task.source)));
    savePrefs();
  }
  leftOut = null;
  render();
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
function burst(x, y, count = 12, colors = COLORS, spread = 1) {
  if (calm()) return;
  const box = document.createElement('div');
  box.className = 'burst';
  box.style.left = `${x}px`; box.style.top = `${y}px`;
  for (let n = 0; n < count; n++) {
    const piece = document.createElement('i');
    const angle = (n / count) * Math.PI * 2 + Math.random() * 0.6;
    const reach = (34 + Math.random() * 46) * spread;
    piece.style.setProperty('--dx', `${Math.cos(angle) * reach}px`);
    piece.style.setProperty('--dy', `${Math.sin(angle) * reach - 14}px`);
    piece.style.setProperty('--spin', `${Math.round(Math.random() * 360 - 180)}deg`);
    piece.style.setProperty('--c', colors[n % colors.length]);
    piece.style.setProperty('--r', n % 2 ? '50%' : '1px');
    piece.style.setProperty('--t', `${520 + Math.round(Math.random() * 260)}ms`);
    box.append(piece);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 900);
}
let toastTimer;
let toastUndo = null;
// `undo` adds an Undo button: the id of a task to reopen, for a tick on the wrong row, or what to do.
function toast(text, undo = '', stay = 0) {
  toastUndo = undo;
  const el = $('#toast');
  el.textContent = text;
  if (undo) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Undo';
    button.dataset.undo = '';
    el.append(' ', button);
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), stay || (undo ? 8000 : 4000));
}

let renderTimer;
function toggleComplete(uid, source) {
  const done = !metaComplete(state.meta, uid);
  updateMeta(state.meta, uid, { completed: done });
  // Something that repeats comes round again; taking the tick back takes that copy away.
  let again = null;
  if (done) ({ tasks: state.tasks, next: again } = addNextOccurrence(state.tasks, state.meta, uid));
  else state.tasks = dropNextOccurrence(state.tasks, state.meta, uid);
  saveState();

  // Show the result on the spot, then redraw the lists once the animation has played.
  const row = source?.closest('.assignment-row, .next-move');
  const animate = done && row && !calm();
  if (animate) {
    row.classList.toggle('done', row.matches('.assignment-row'));
    row.classList.add('just-done');
    const check = row.querySelector('.check-button');
    if (check) check.textContent = '✓';
    // The calendar's own squares cross it out at the same moment.
    for (const mark of document.querySelectorAll('[data-cal-uid]')) if (mark.dataset.calUid === uid) { mark.classList.add('done', 'just-crossed'); mark.classList.remove('late'); }
  }
  if (done) {
    // What is left this week, counted the way the compass counts it (work carried over included).
    const week = weekProgress(activeTasks(), state.meta);
    const left = week.total - week.done;
    const spot = (row?.querySelector('.check-button') || source)?.getBoundingClientRect();
    if (spot && !left) burst(spot.left + spot.width / 2, spot.top + spot.height / 2, 28, undefined, 1.6);
    if (!left && !calm()) {
      setTimeout(() => burst(innerWidth * 0.3, innerHeight * 0.35, 22), 160);
      setTimeout(() => burst(innerWidth * 0.7, innerHeight * 0.3, 22), 320);
    }
    if (!calm()) navigator.vibrate?.(left ? [18, 40, 10] : [24, 60, 24, 60, 50]);
    toast(again ? `${CHEERS[Math.floor(Math.random() * CHEERS.length)]} It comes round again ${longDay(again.due)}.` : left ? `${CHEERS[Math.floor(Math.random() * CHEERS.length)]} ${left} to go this week.` : 'Everything due this week is done. Enjoy the quiet.', uid);
    // On the week's last tick the question waits, so it does not sit over the compass being mended.
    if (prefs.timeQuestion && !isEvent(state.tasks.find(task => task.uid === uid))) {
      if (left || calm()) askTime(uid); else setTimeout(() => { if (metaComplete(state.meta, uid)) askTime(uid); }, 3400);
    }
  } else {
    hideTimeCard();
    toast('Back on your list.');
  }
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    render();
    if (animate) for (const count of document.querySelectorAll('.completed-count')) count.classList.add('bump');
  }, animate ? 620 : 0);
}
/** A focus button was pressed: a class or list, "My picks only", or Clear. */
function changeFocus(button) {
  const scope = button.dataset.scope;
  const focus = prefs.focus[scope];
  let again = '[data-focus-picks]';
  if ('focusClear' in button.dataset) { focus.groups = []; focus.picks = false; }
  else if ('focusPicks' in button.dataset) focus.picks = !focus.picks;
  else {
    const name = button.dataset.focusGroup;
    focus.groups = focus.groups.includes(name) ? focus.groups.filter(other => other !== name) : [...focus.groups, name];
    again = `[data-focus-group="${CSS.escape(name)}"]`;
  }
  savePrefs();
  render();
  $(`#plan${scope[0].toUpperCase()}${scope.slice(1)} ${again}`)?.focus();
}
// After finishing something: one tap to record how long it really took.
let timeCardTimer;
function hideTimeCard() { clearTimeout(timeCardTimer); $('#timeCard').hidden = true; }
function askTime(uid) {
  const estimate = effortOf(state.meta, uid);
  $('#timeChoices').innerHTML = TIME_CHOICES.map(minutes =>
    `<button type="button" class="${minutes === estimate ? 'planned' : ''}" data-took="${minutes}" data-took-uid="${escapeHtml(uid)}" aria-label="${hours(minutes)}${minutes === estimate ? ', what you planned' : ''}">${hours(minutes)}</button>`
  ).join('') + `<button type="button" data-took-other="${escapeHtml(uid)}">Other</button>`;
  $('#timeCard').hidden = false;
  clearTimeout(timeCardTimer);
  timeCardTimer = setTimeout(hideTimeCard, 12000);
}
function recordTime(uid, minutes) {
  if (metaComplete(state.meta, uid)) { updateMeta(state.meta, uid, { actual: minutes }); saveState(); render(); }
  hideTimeCard();
  toast('Recorded. See how it compares under Progress.');
}

async function exportReminders() {
  const open = activeTasks().filter(task => !isComplete(task) && hasDate(task) && !isPastDue(task.due));
  if (!open.length) { toast('No upcoming deadlines to remind you about.'); return; }
  const text = buildReminderCalendar(open, { lead: prefs.lead });
  const file = new File([text], 'calendar-compass-deadlines.ics', { type: 'text/calendar' });
  // Phones: hand the file to the share sheet, where "Calendar" is one tap. Elsewhere: download it.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Calendar Compass deadlines' }); return; }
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

// --- The edit screen: one form for assignments and Life items ------------------------
const pad = number => String(number).padStart(2, '0');
/** A moment as the date and time boxes show it. A Life item due at 23:59 has no time of its own. */
function whenFields(iso, blankEndOfDay) {
  const d = new Date(iso);
  const endOfDay = blankEndOfDay && d.getHours() === 23 && d.getMinutes() === 59;
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: endOfDay ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}
/** Shows a number of minutes in one of the two "how long" choosers ('Effort' or 'Took'). */
function setMinutes(name, value) {
  const select = $(`#item${name}`), text = value == null ? '' : String(value);
  const known = [...select.options].some(option => option.value === text);
  select.value = known ? text : 'other';
  $(`#item${name}Other`).value = known ? '' : text;
  $(`#item${name}OtherWrap`).hidden = known;
}
/** Reads it back: a whole number of minutes, null for "Not recorded", NaN when it makes no sense. */
function readMinutes(name, max) {
  const select = $(`#item${name}`);
  if (select.value === '') return null;
  const minutes = Math.round(Number(select.value === 'other' ? $(`#item${name}Other`).value : select.value));
  return minutes >= 1 && minutes <= max ? minutes : NaN;
}
let itemPreset = {};          // what a new item starts with: { date, list }
let typed = null;             // what was understood from the name box of a new item, while it is being used
let typedOff = false;         // "Keep my exact words" was chosen
const touched = new Set();    // boxes the person set by hand: typing in the name no longer changes these
/** Shows which of the list buttons matches what is in the box. */
function markList() {
  const current = $('#itemList').value.trim() || 'Personal';
  for (const chip of document.querySelectorAll('[data-list-name]')) chip.setAttribute('aria-pressed', String(chip.dataset.listName === current));
}
function openItemDialog(uid = '', focus = '', preset = {}) {
  const task = uid ? state.tasks.find(t => t.uid === uid) : null;
  if (uid && !task) return;
  const canvas = task?.section === 'canvas';
  const entry = task ? state.meta[task.uid] : null;
  const when = task && hasDate(task) ? whenFields(task.due, !canvas) : { date: preset.date || '', time: '' };
  itemPreset = preset; typed = null; typedOff = false; touched.clear();
  $('#itemUid').value = task ? task.uid : '';
  $('#itemEyebrow').textContent = canvas ? task.course : '';
  $('#itemEyebrow').hidden = !canvas;
  $('#itemTitle').textContent = canvas ? task.title : task ? 'Edit' : 'Add something';
  $('#itemLifeFields').hidden = canvas;
  $('#itemName').value = task ? task.title : '';
  $('#itemTyped').hidden = true;
  const url = safeUrl(task?.url);
  $('#itemLink').hidden = !url;
  if (url) $('#itemLink').href = url;
  $('#itemList').value = task && !canvas ? task.course : preset.list || '';
  // Lists already in use are one tap away.
  $('#listNames').innerHTML = [...new Set(state.tasks.filter(item => item.section === 'life' && !item.deleted).map(item => item.course))].sort()
    .map(name => `<button type="button" class="chip" data-list-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join('');
  markList();
  $('#itemListWrap').hidden = canvas;
  $('#itemEventWrap').hidden = canvas;
  $('#itemEvent').checked = isEvent(task);
  $('#itemEnd').value = isEvent(task) ? whenFields(task.ends, false).time : '';
  $('#itemRepeatWrap').hidden = canvas;
  $('#itemRepeat').value = task ? repeatKind(task) : '';
  $('#itemImportant').checked = task ? isPinned(state.meta, task.uid) : false;
  $('#itemNoDay').hidden = canvas;
  $('#itemDate').value = when.date;
  $('#itemTime').value = when.time;
  $('#itemForm').dataset.when = `${when.date}T${when.time}`;
  $('#itemDateHint').hidden = !canvas;
  $('#itemCanvasDate').hidden = !task?.canvasDue;
  $('#itemUseCanvas').hidden = false;
  if (task?.canvasDue) $('#itemCanvasText').textContent = `You changed this date. Canvas says ${longWhen(task.canvasDue)}.`;
  setMinutes('Effort', task ? effort(task) : 30);
  const done = Boolean(task) && !task.deleted && isComplete(task);
  $('#itemTookWrap').dataset.done = done ? '1' : '';
  eventFields();
  markDay();
  setMinutes('Took', done ? entry?.actual ?? null : null);
  $('#itemNotes').value = entry?.notes || '';
  $('#itemRemove').hidden = !task;
  $('#itemCopy').hidden = !task || canvas;
  $('#itemError').textContent = '';
  // The rest stays folded unless something in it is needed straight away.
  $('#itemMore').open = isEvent(task) || ['List', 'Took', 'Notes'].includes(focus);
  $('#itemDialog').showModal();
  $('#itemDialog').scrollTop = 0;
  if (focus) $(`#item${focus}`).focus();
  else if (!task) $('#itemName').focus();
  else $('#itemTitle').focus();
}
/**
 * Reads the name of a new item as it is typed: "pay rent friday 5pm" fills in the day and the
 * time, and a line says what will be saved. Anything set by hand is left as it was set.
 */
function readTyped() {
  if ($('#itemUid').value) return;
  const read = typedOff ? null : parseQuickAdd($('#itemName').value, new Date(), lifeListNames());
  typed = read?.title && (read.due || read.repeat || read.list || read.minutes) ? read : null;
  const put = (id, value) => { if (!touched.has(id)) $(`#${id}`).value = value; };
  const when = typed?.due ? whenFields(typed.due, !typed.hasTime) : { date: itemPreset.date || '', time: '' };
  put('itemDate', when.date);
  put('itemTime', when.time);
  put('itemList', typed?.list || itemPreset.list || '');
  put('itemRepeat', typed?.repeat || '');
  put('itemEnd', typed?.ends ? whenFields(typed.ends, false).time : '');
  if (!touched.has('itemEvent')) $('#itemEvent').checked = Boolean(typed?.ends);
  if (!touched.has('itemEffort')) setMinutes('Effort', typed?.minutes ?? 30);
  eventFields();
  markDay();
  showTyped();
}
function showTyped() {
  $('#itemTyped').hidden = !typed;
  if (!typed) return;
  const date = $('#itemDate').value, time = $('#itemTime').value, end = $('#itemEvent').checked && $('#itemEnd').value;
  const parts = [
    date ? new Date(`${date}T12:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }) : 'no day',
    date && time ? (end ? rangeText(`${date}T${time}`, `${date}T${end}`) : new Date(`${date}T${time}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : '',
    repeatWords($('#itemRepeat').value), $('#itemList').value ? `in ${$('#itemList').value}` : ''
  ].filter(Boolean);
  $('#itemTypedText').innerHTML = `Will be added as <strong>${escapeHtml(typed.title)}</strong> · ${escapeHtml(parts.join(' · '))}`;
}
/** Lights up Today, Tomorrow or No day to match the date box. */
const dayFromNow = days => { const d = new Date(); d.setDate(d.getDate() + days); return dayKey(d); };
function markDay() {
  const date = $('#itemDate').value;
  for (const chip of document.querySelectorAll('[data-day]')) chip.setAttribute('aria-pressed', String(date === (chip.dataset.day ? dayFromNow(Number(chip.dataset.day)) : '')));
}
function pickDay(value) {
  touched.add('itemDate');
  $('#itemDate').value = value ? dayFromNow(Number(value)) : '';
  if (!value) { touched.add('itemTime'); $('#itemTime').value = ''; }
  markDay();
  clearClash();
  showTyped();
}
/** Shows the boxes that fit: an event has an end time and no estimate of its own. */
function eventFields() {
  const event = !$('#itemEventWrap').hidden && $('#itemEvent').checked;
  const canvas = $('#itemEventWrap').hidden;
  $('#itemEndWrap').hidden = !event;
  $('#itemEffortWrap').hidden = event;
  $('#itemTookWrap').hidden = event || !$('#itemTookWrap').dataset.done;
  $('#itemDateLabel').textContent = canvas ? 'Due date' : 'Which day?';
  $('#itemTimeLabel').textContent = event ? 'Starts at' : canvas ? 'Time' : 'Time (if it has one)';
  clearClash();
}
// A clash warning is shown once; saving again without changing the time goes ahead.
let clashOk = '';
function clearClash() {
  clashOk = '';
  $('#itemClash').hidden = true;
  $('#itemSave').textContent = $('#itemUid').value ? 'Save' : 'Add';
}
function clashText(clashes) {
  const first = clashes[0];
  return `${first.task.title} (${longDay(first.start)}, ${rangeText(first.start, first.end)})${clashes.length > 1 ? ` and ${clashes.length - 1} more` : ''}`;
}
function saveItem() {
  const fail = (text, folded = false) => { $('#itemError').textContent = text; if (folded) $('#itemMore').open = true; };
  let uid = $('#itemUid').value;
  const task = uid ? state.tasks.find(t => t.uid === uid) : null;
  const canvas = task?.section === 'canvas';
  const date = $('#itemDate').value, time = $('#itemTime').value;
  if (!canvas && !$('#itemName').value.trim()) { $('#itemName').focus(); return fail('Type what it is first.'); }
  if (time && !date) return fail('Choose a day as well, or clear the time.');
  if (canvas && !date) return fail('An assignment needs a due date.');
  const event = !canvas && $('#itemEvent').checked, endTime = $('#itemEnd').value;
  if (event && (!date || !time)) return fail('Something at a set time needs a day and a start time.', true);
  if (event && !endTime) return fail('Choose when it ends.', true);
  const starts = date ? new Date(`${date}T${time || '23:59'}`) : null;
  let ends = null;
  if (event) {
    // An end at or before the start is the next day: a night shift.
    ends = new Date(`${date}T${endTime}`);
    if (ends <= starts) ends.setDate(ends.getDate() + 1);
  }
  const minutes = event ? Math.min(1440, Math.round((ends - starts) / 60000)) : readMinutes('Effort', 1440);
  if (!minutes) return fail('Enter how long it will take in minutes, up to 24 hours (1440).', true);
  if (event) {
    const repeat = $('#itemRepeat').value, key = `${date}T${time}-${endTime}-${repeat}`;
    const clashes = findClashes(state.tasks.filter(other => shown(other.section)), state.meta, { uid: uid || 'new', section: 'life', due: starts.toISOString(), ends: ends.toISOString(), repeat }, { ahead: true });
    if (clashes.length && clashOk !== key) {
      clashOk = key;
      $('#itemClash').textContent = `This overlaps ${clashText(clashes)}. Change the time, or choose ${task ? 'Save' : 'Add'} anyway.`;
      $('#itemClash').hidden = false;
      $('#itemSave').textContent = `${task ? 'Save' : 'Add'} anyway`;
      $('#itemError').textContent = '';
      return;
    }
  }
  const done = Boolean(task) && !task.deleted && isComplete(task);
  const took = done ? readMinutes('Took', 6000) : null;
  if (Number.isNaN(took)) return fail('Enter how long it took in minutes, or choose Not recorded.', true);
  const whenChanged = `${date}T${time}` !== $('#itemForm').dataset.when;
  const due = date ? new Date(`${date}T${time || '23:59'}`) : null;
  try {
    if (canvas) {
      if (whenChanged) {
        // Choosing the date Canvas gave puts the assignment back exactly as Canvas has it.
        const official = task.canvasDue ? whenFields(task.canvasDue, false) : null;
        state.tasks = changeDue(state.tasks, uid, official && official.date === date && official.time === time ? task.canvasDue : due);
      }
    } else {
      const fields = { title: typed ? typed.title : $('#itemName').value, list: $('#itemList').value, due, repeat: $('#itemRepeat').value, ends };
      if (task) state.tasks = editItem(state.tasks, uid, fields);
      else {
        uid = `life-${crypto.randomUUID()}`;
        state.tasks = addItem(state.tasks, fields, uid).tasks;
      }
    }
  } catch (error) { return fail(error.message); }
  // One stamped change for whatever moved among the estimate, the notes and the time it took.
  const entry = state.meta[uid], changes = {}, notes = $('#itemNotes').value.trim();
  if (!task || effortOf(state.meta, uid) !== minutes) changes.effort = minutes;
  if ((entry?.notes || '') !== notes) changes.notes = notes;
  if (done && (entry?.actual ?? null) !== took) changes.actual = took;
  if (Boolean(entry?.pinned) !== $('#itemImportant').checked) changes.pinned = $('#itemImportant').checked;
  if (Object.keys(changes).length) updateMeta(state.meta, uid, changes);
  saveState();
  $('#itemDialog').close();
  render();
  const saved = state.tasks.find(t => t.uid === uid);
  toast(task ? 'Saved.' : `Added: ${saved.title} · ${hasDate(saved) ? formatDue(saved) : 'any time'}.`, '', 5000);
}
function toggleRemoved(uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  const removing = !task.deleted;
  setDeleted(state.tasks, uid, removing);
  saveState();
  render();
  toast(removing ? 'Removed.' : 'Back on your list.', removing ? () => toggleRemoved(uid) : '', removing ? 8000 : 0);
}
function copyItem(uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  const copy = `life-${crypto.randomUUID()}`;
  state.tasks = addItem(state.tasks, { title: `${task.title.slice(0, 190)} (copy)`, list: task.course, due: hasDate(task) ? new Date(task.due) : null, repeat: repeatKind(task), ends: task.ends || null }, copy).tasks;
  updateMeta(state.meta, copy, { effort: effort(task), notes: state.meta[uid]?.notes || '' });
  saveState();
  render();
  openItemDialog(copy);
}

// --- What was understood, in words: used by the import preview ----------------------------
function quickParts(read) {
  const due = read.due;
  return [
    due ? due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(due.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }) : 'no date',
    read.ends ? rangeText(due, read.ends) : due && read.hasTime ? due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '',
    repeatWords(read.repeat),
    read.list ? `in ${read.list}` : '',
    read.minutes && !read.ends ? `${read.minutes} min` : ''
  ].filter(Boolean);
}

// --- Calendar pages: the month at a glance, one for each section ---------------------------------
const CAL_IDS = { all: 'calAll', canvas: 'calCanvas', life: 'calLife' };
const calAt = {}; // per scope: the month showing and the day picked
function calState(scope) {
  if (!calAt[scope]) { const now = new Date(); calAt[scope] = { year: now.getFullYear(), month: now.getMonth(), day: dayKey(now), turn: '' }; }
  return calAt[scope];
}
function renderCalendar(scope) {
  const root = $(`#${CAL_IDS[scope]}`);
  const at = calState(scope);
  const days = monthGrid(scoped(scope), state.meta, at.year, at.month).weeks.flat();
  const late = item => !item.done && !item.ghost && isOverdue(item.task);
  const marks = item => `${item.done ? 'done' : ''} ${item.ghost ? 'ghost' : ''} ${late(item) ? 'late' : ''}`;
  const cell = day => {
    const done = day.items.filter(item => item.done).length;
    const said = `${day.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}: ${day.items.length ? `${plural(day.items.length, 'thing')}, ${done} done` : 'nothing'}`;
    return `<button type="button" class="cal-day ${day.inMonth ? '' : 'out'} ${day.today ? 'today' : ''} ${day.key === at.day ? 'picked' : ''}" data-cal-day="${day.key}" aria-pressed="${day.key === at.day}" aria-label="${escapeHtml(said)}">
      <span class="cal-num">${day.date.getDate()}</span>
      <span class="cal-items">${day.items.slice(0, 3).map(item => `<span class="cal-item ${marks(item)}" ${item.ghost ? '' : `data-cal-uid="${escapeHtml(item.task.uid)}"`} style="--course:${courseColor(item.task.course)}">${item.done ? '✓ ' : ''}${escapeHtml(item.task.title)}</span>`).join('')}${day.items.length > 3 ? `<span class="cal-more">+${day.items.length - 3} more</span>` : ''}</span>
      <span class="cal-dots">${day.items.slice(0, 4).map(item => `<i class="${marks(item)}" ${item.ghost ? '' : `data-cal-uid="${escapeHtml(item.task.uid)}"`} style="--course:${courseColor(item.task.course)}"></i>`).join('')}${day.items.length > 4 ? '<b>+</b>' : ''}</span>
    </button>`;
  };
  const picked = days.find(day => day.key === at.day);
  const clock = item => (item.ends ? rangeText(item.when, item.ends) : new Date(item.when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  const ghostRow = item => `<article class="assignment-row ghost-row"><span class="ghost-mark" aria-hidden="true">↻</span>
      <div class="assignment-main"><div class="course-label"><i style="--course:${courseColor(item.task.course)}"></i>${escapeHtml(item.task.course)}</div><strong>${escapeHtml(item.task.title)}</strong><small>Comes round again on this day (${repeatWords(repeatKind(item.task))}). It can be ticked once the one before it is done.</small></div>
      <div class="assignment-due">${item.ends || new Date(item.when).getHours() !== 23 ? clock(item) : ''}</div></article>`;
  const canAdd = scope !== 'canvas' && shown('life');
  const detail = !picked ? '<p class="view-copy">Tap a day to see what is on it.</p>'
    : `<h3 class="week-heading">${picked.date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}<span>${picked.items.length ? plural(picked.items.length, 'thing') : 'Nothing on this day'}</span></h3>
      ${picked.items.map(item => (item.ghost ? ghostRow(item) : taskRow(item.task))).join('')}
      ${canAdd ? `<p class="cal-add"><button class="secondary-button" type="button" data-cal-add="${picked.key}">Add something on this day</button></p>` : ''}`;
  root.innerHTML = `<div class="cal-head">
      <h2>${new Date(at.year, at.month, 1).toLocaleDateString([], { month: 'long', year: 'numeric' })}</h2>
      <div class="cal-nav"><button type="button" data-cal-move="-1" aria-label="Previous month">‹</button><button type="button" data-cal-today>Today</button><button type="button" data-cal-move="1" aria-label="Next month">›</button></div>
    </div>
    <div class="cal-names" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(name => `<span>${name}</span>`).join('')}</div>
    <div class="cal-grid ${calm() ? '' : at.turn}">${days.map(cell).join('')}</div>
    <div class="cal-detail" aria-live="polite">${detail}</div>`;
  at.turn = '';
}
/** A click inside a calendar: another month, back to today, a day, or adding to a day. */
function calendarClick(e) {
  const root = e.target.closest('[data-cal]');
  if (!root) return false;
  const scope = root.dataset.cal, at = calState(scope);
  const move = e.target.closest('[data-cal-move]'), day = e.target.closest('[data-cal-day]'), add = e.target.closest('[data-cal-add]');
  if (move) {
    const to = new Date(at.year, at.month + Number(move.dataset.calMove), 1);
    Object.assign(at, { year: to.getFullYear(), month: to.getMonth(), turn: Number(move.dataset.calMove) > 0 ? 'turn-next' : 'turn-prev' });
  } else if (e.target.closest('[data-cal-today]')) {
    const now = new Date();
    Object.assign(at, { year: now.getFullYear(), month: now.getMonth(), day: dayKey(now), turn: 'turn-today' });
  } else if (day) {
    // A greyed day from the month before or after turns the page to that month.
    const [year, month] = day.dataset.calDay.split('-').map(Number);
    if (year !== at.year || month - 1 !== at.month) at.turn = year * 12 + month - 1 > at.year * 12 + at.month ? 'turn-next' : 'turn-prev';
    Object.assign(at, { year, month: month - 1, day: day.dataset.calDay });
  } else if (add) { openItemDialog('', '', { date: add.dataset.calAdd }); return true; }
  else return false;
  renderCalendar(scope);
  const again = move ? `[data-cal-move="${move.dataset.calMove}"]` : day ? `[data-cal-day="${day.dataset.calDay}"]` : '[data-cal-today]';
  root.querySelector(again)?.focus({ preventScroll: true });
  return true;
}

// --- Bringing calendars and lists into Life Compass ----------------------------------------
let pendingImport = null; // what was read and is waiting for a yes: { kind, label, list, items, past, unread, once }
let lifeImports = [];
const lifeListNames = () => listLists(state.tasks, state.meta).map(list => list.name);
const IMPORT_ROWS = 60;
const IMPORT_LIMIT = 500; // most that one import brings in, so a huge file cannot fill the device in one go
function showImport(found) {
  if (found && found.items.length > IMPORT_LIMIT) found = { ...found, over: found.items.length - IMPORT_LIMIT, items: found.items.slice(0, IMPORT_LIMIT) };
  pendingImport = found;
  renderImportPreview();
  if (!found) return;
  const box = $('#importPreview');
  box.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  box.focus({ preventScroll: true });
}
async function readLifeFile(file) {
  const name = file.name || 'that file', kind = name.split('.').pop().toLowerCase();
  if (kind === 'zip') return toast('That is a .zip. Open it first, then choose the .ics file inside it.', '', 9000);
  if (file.size > 5000000) return toast('That file is too large to read here.', '', 6000);
  const text = await file.text();
  if (kind === 'ics' || text.slice(0, 2000).toUpperCase().includes('BEGIN:VCALENDAR')) {
    const read = readCalendarFile(text);
    const list = read.name || 'Personal';
    showImport({ kind: 'calendar', label: name, ...read, list: lifeListNames().find(known => known.toLowerCase() === list.toLowerCase()) || list });
  } else {
    const read = kind === 'csv' ? readCsv(text, new Date(), lifeListNames()) : readLines(text, new Date(), lifeListNames());
    showImport({ kind: 'list', label: name, past: 0, once: 0, ...read, list: listGroup.life || 'Personal' });
  }
}
function readPaste() {
  const text = $('#pasteInput').value;
  if (!text.trim()) { $('#pasteInput').focus(); return toast('Paste or type a list first, one item per line.'); }
  showImport({ kind: 'paste', label: 'your pasted list', past: 0, once: 0, ...readLines(text, new Date(), lifeListNames()), list: listGroup.life || 'Personal' });
}
function importRow(item) {
  const timed = item.due && !(item.due.getHours() === 23 && item.due.getMinutes() === 59);
  const parts = quickParts({ ...item, hasTime: timed, list: item.list || '', minutes: item.minutes || null });
  const clashes = item.ends ? findClashes(state.tasks.filter(other => shown(other.section)), state.meta, { uid: item.uid || 'new', section: 'life', due: item.due.toISOString(), ends: item.ends.toISOString(), repeat: item.repeat }, { ahead: true }) : [];
  return `<div class="import-row"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(parts.join(' · '))}</small>${clashes.length ? `<small class="late">Overlaps ${escapeHtml(clashText(clashes))}</small>` : ''}${item.note ? `<small>${escapeHtml(item.note)}</small>` : ''}</div>`;
}
function renderImportPreview() {
  const found = pendingImport;
  $('#importPreview').hidden = !found;
  if (!found) return;
  const count = found.items.length;
  $('#importTitle').textContent = count ? `Found ${plural(count, 'item')} in ${found.label}` : `Nothing to add from ${found.label}`;
  const notes = [];
  if (count) notes.push('Nothing has been added yet. Check the list, then choose Add.');
  if (found.past) notes.push(`${found.past} ${found.past === 1 ? 'entry' : 'entries'} already over ${found.past === 1 ? 'was' : 'were'} left out.`);
  if (found.unread) notes.push(`${found.unread} ${found.unread === 1 ? 'entry' : 'entries'} could not be read.`);
  if (found.once) notes.push(`${found.once} ${found.once === 1 ? 'repeats' : 'repeat'} in a way this app cannot follow and ${found.once === 1 ? 'comes' : 'come'} in once.`);
  if (found.over) notes.push(`That is a lot at once: the first ${IMPORT_LIMIT} are here, and ${found.over} more were left out. Add these, then bring in the rest in a second go.`);
  if (!count && !notes.length) notes.push(found.kind === 'calendar' ? 'No dated entries were found. Make sure it is a calendar file; its name ends in .ics.' : 'No items were found.');
  $('#importSummary').textContent = notes.join(' ');
  $('#importListWrap').hidden = !count;
  $('#importListWrap').firstChild.textContent = found.kind === 'calendar' ? 'Put them in the list' : 'Put items with no #List of their own in';
  $('#importListName').value = found.list;
  $('#importRows').innerHTML = found.items.slice(0, IMPORT_ROWS).map(importRow).join('') + (count > IMPORT_ROWS ? `<p class="view-copy plan-note">And ${count - IMPORT_ROWS} more.</p>` : '');
  $('#importAdd').hidden = !count;
  $('#importAdd').textContent = `Add ${plural(count, 'item')}`;
  $('#importCancel').textContent = count ? 'Cancel' : 'Close';
}
function addImport() {
  const found = pendingImport;
  if (!found?.items.length) return;
  const typed = $('#importListName').value.replace(/ +/g, ' ').trim();
  const list = lifeListNames().find(known => known.toLowerCase() === typed.toLowerCase()) || (typed ? typed[0].toUpperCase() + typed.slice(1) : '');
  const result = mergeLifeImport(state.tasks, state.meta, found.items, list, () => `life-${crypto.randomUUID()}`);
  state.tasks = result.tasks;
  saveState();
  if (found.kind === 'paste') $('#pasteInput').value = '';
  pendingImport = null;
  renderImportPreview();
  render();
  const parts = [];
  if (result.added) parts.push(`Added ${plural(result.added, 'item')}.`);
  if (result.updated) parts.push(`Updated ${result.updated}.`);
  if (result.skipped) parts.push(result.added || result.updated ? `${result.skipped} already here.` : 'Already up to date: nothing new was found.');
  toast(parts.join(' '), '', 6000);
}
function renderImports() {
  lifeImports = listImports(state.tasks);
  $('#importList').innerHTML = lifeImports.length ? lifeImports.map((batch, index) => {
    const when = new Date(batch.addedAt).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const count = batch.removed ? `${plural(batch.total, 'item')} · removed` : batch.active === batch.total ? plural(batch.total, 'item') : `${batch.active} of ${plural(batch.total, 'item')} on your lists`;
    return `<article class="calendar-row ${batch.removed ? 'removed' : ''}">
        <div><strong>${escapeHtml(batch.titles.slice(0, 3).join(', '))}${batch.titles.length > 3 ? ` and ${batch.titles.length - 3} more` : ''}</strong><small>${count} · in ${escapeHtml(batch.lists.join(', '))}</small><small>Brought in ${when}</small></div>
        <button class="secondary-button ${batch.removed ? '' : 'danger'}" type="button" data-import="${index}">${batch.removed ? 'Restore' : 'Remove'}</button>
      </article>`;
  }).join('') : '<div class="empty-state"><strong>Nothing brought in yet.</strong><p>Choose a file or paste a list above.</p></div>';
}
function toggleImport(batch) {
  const removing = !batch.removed;
  const changed = setImportDeleted(state.tasks, batch.id, removing);
  saveState();
  render();
  toast(removing ? `Removed ${plural(changed, 'item')}. Restore them here whenever you like.` : `Restored ${plural(changed, 'item')}.`);
}

// --- Managing Life lists -------------------------------------------------------------------
let listsMode = null; // { name, action: 'rename' | 'delete' }: the list being changed
function renderLists() {
  const lists = listLists(state.tasks, state.meta);
  $('#listsError').textContent = '';
  $('#listsBody').innerHTML = lists.length ? lists.map(list => {
    const name = escapeHtml(list.name);
    if (listsMode?.name === list.name && listsMode.action === 'rename') {
      return `<form class="list-row editing" data-list="${name}"><label>New name for ${name}<input type="text" maxlength="60" value="${name}" autocomplete="off"></label><div class="list-actions"><button class="primary-button small" type="submit">Save</button><button class="secondary-button small" type="button" data-list-cancel>Cancel</button></div></form>`;
    }
    if (listsMode?.name === list.name && listsMode.action === 'delete') {
      const others = lists.filter(other => other !== list);
      return `<div class="list-row editing" data-list="${name}"><p><strong>Delete ${name}?</strong> It has ${plural(list.total, 'item')}.</p>
        ${others.length ? `<label>Move ${list.total === 1 ? 'it' : 'them'} to<select>${others.map(other => `<option>${escapeHtml(other.name)}</option>`).join('')}</select></label>` : ''}
        <div class="list-actions">${others.length ? '<button class="primary-button small" type="button" data-list-move>Move</button>' : ''}<button class="secondary-button small danger" type="button" data-list-remove>Remove the ${list.total === 1 ? 'item' : 'items'}</button><button class="secondary-button small" type="button" data-list-cancel>Cancel</button></div></div>`;
    }
    return `<div class="list-row" data-list="${name}"><span class="plan-dot" style="--course:${courseColor(list.name)}"></span><div><strong>${name}</strong><small>${plural(list.total, 'item')} · ${list.open} open</small></div><button class="secondary-button small" type="button" data-list-rename aria-label="Rename ${name}">Rename</button><button class="secondary-button small" type="button" data-list-delete aria-label="Delete ${name}">Delete</button></div>`;
  }).join('') : '<p class="view-copy">No lists yet. Add something and give it a list under More options.</p>';
}
/** Rename, or move everything into another list: the same thing underneath. */
function moveList(from, to) {
  let result;
  try { result = renameList(state.tasks, from, to); }
  catch (error) { $('#listsError').textContent = error.message; return; }
  state.tasks = result.tasks;
  // Anything pointing at the old name follows it.
  if (listGroup.life === from) listGroup.life = result.name;
  prefs.focus.life.groups = [...new Set(prefs.focus.life.groups.map(name => (name === from ? result.name : name)))];
  savePrefs();
  saveState();
  listsMode = null;
  render();
  renderLists();
  toast(result.moved ? `${plural(result.moved, 'item')} now in ${result.name}.` : 'Nothing changed.');
}
function listsClick(e) {
  const row = e.target.closest('[data-list]');
  if (!row) return;
  const name = row.dataset.list;
  if (e.target.closest('[data-list-rename]')) listsMode = { name, action: 'rename' };
  else if (e.target.closest('[data-list-delete]')) listsMode = { name, action: 'delete' };
  else if (e.target.closest('[data-list-cancel]')) listsMode = null;
  else if (e.target.closest('[data-list-move]')) { moveList(name, row.querySelector('select').value); return; }
  else if (e.target.closest('[data-list-remove]')) {
    const removed = removeList(state.tasks, name);
    saveState();
    listsMode = null;
    render();
    renderLists();
    toast(`Removed ${plural(removed, 'item')}. To bring one back, set the filter on All items to Removed.`);
    return;
  } else return;
  renderLists();
  $('#listsBody').querySelector('.editing input, .editing select, .editing button')?.focus();
}

// --- Guided tour ------------------------------------------------------------------
// Each step names the page it describes; the app turns to that page behind the tour.
// `main` steps make up the short tour. `help` says which page's "How this page works" link replays the step.
const TOUR = [
  { main: true, at: 'overview', help: [], title: 'Welcome to Calendar Compass', text: 'One list of what you need to do, and when. It works on this device straight away, with no account. Here are the basics in five short steps.' },
  { main: true, at: 'overview', help: ['overview'], title: 'Home: your list', text: '“Do this first” is the most urgent thing. Everything else is under it, by the day it is due. When you finish something, tap the circle beside it. To change it, choose Edit.' },
  { at: 'overview', help: ['overview'], title: 'The compass', text: 'Every Monday the compass starts in pieces. Each thing you finish mends it a little, and when everything due this week is done it is whole. The words beside it say how many are done.' },
  { at: 'overview', help: ['overview'], title: 'Seeing less at once', text: 'Open “Numbers and filters” to show only school, only one list, or only what you marked as important. To mark something, choose Edit, then “This is important”. The compass still counts everything.' },
  { main: true, at: 'life', needs: 'life', help: ['overview', 'life'], title: 'Add something', text: 'Choose “Add something”, type what it is, and pick the day. You can also type the day with it, such as “dentist tuesday 3pm”, and the day and time fill themselves in.' },
  { main: true, at: 'canvas/calendars', needs: 'canvas', help: ['canvas'], title: 'School: add your Canvas file', text: 'Canvas can give you a file with all your due dates. “Show me the steps” explains how to get it. Choose that file here, and add it again whenever new work is posted. Nothing is listed twice.' },
  { at: 'canvas', needs: 'canvas', help: ['canvas'], title: 'Old assignments are left out', text: 'Canvas does not say what you already handed in. So work that was due before the day you add the file is left out, with a button to add it anyway. Anything you miss after that does show as overdue.' },
  { at: 'canvas/assignments', needs: 'canvas', help: ['canvas'], title: 'All your schoolwork', text: 'Every assignment, week by week. Tap the circle when it is done. Use the boxes at the top to search, or to see one class. Edit lets you change a date or add a note.' },
  { at: 'life', needs: 'life', help: ['life'], title: 'Things at a set time', text: 'For an appointment, a class or a shift, type both times, such as “dentist tuesday 3pm-4pm”, or tick “It has a start and an end” under More options. You are told when two of them overlap.' },
  { at: 'life/items', needs: 'life', help: ['life'], title: 'All your items', text: 'Everything you have added, week by week. Things without a day are at the end. Something that repeats comes back on its next date once you tick it off. “Manage lists” renames or deletes a list.' },
  { at: 'life/import', needs: 'life', help: ['life'], title: 'Bring in another calendar', text: 'This page reads a calendar file from Apple, Google or Outlook, or a list you paste. You see what it found before anything is added, and you can remove it again later.' },
  { at: 'overview/calendar', help: ['overview', 'canvas', 'life'], title: 'The calendar', text: 'A month at a glance. Tap a day to see what is on it. You can tick things off and edit them right there. Finished things are crossed out.' },
  { at: 'overview', help: ['overview', 'canvas', 'life'], title: 'Ticked the wrong thing?', text: 'Choose Undo on the message that appears. If the message has gone, open “Finished this week” at the bottom of the list and tap the green tick.' },
  { at: 'insights', help: ['insights'], title: 'Progress', text: 'How much you finished each week, how often you were on time, and how many days in a row you finished something.' },
  { main: true, at: 'settings', help: ['settings'], title: 'Use it on your phone and computer', text: 'Make a free account here to see the same list on every device. Without one, everything simply stays on this device. You can see these steps again at any time: choose “Show me around” on this page.' },
  { at: 'settings', help: ['settings'], title: 'Colors and more', text: '“Choose my own colors” lets you pick colors you like and see them before you keep them. Open “More settings” for reminders on your phone, a backup, and which parts of the app show. Not a student? Switch School off there.' }
];
let tour = [], introAt = 0, tourReturn = null, tourWhole = false;
/** Starts the whole tour, or only the steps for one page ('overview', 'canvas', …). */
function startTour(page = '') {
  tour = TOUR.filter(step => (!step.needs || shown(step.needs)) && (page ? step.help.includes(page) : step.main));
  if (!tour.length) return;
  tourReturn = location.hash;
  tourWhole = !page;
  showIntro(0);
}
function showIntro(step) {
  introAt = step;
  const { at, title, text } = tour[step];
  if (location.hash.slice(1) !== at) location.hash = `#${at}`;
  $('#introStep').textContent = `${step + 1} of ${tour.length}`;
  $('#introTitle').textContent = title;
  $('#introText').textContent = text;
  $('#introDots').innerHTML = tour.map((_, index) => `<i class="${index === step ? 'on' : ''}"></i>`).join('');
  $('#introBack').hidden = step === 0;
  $('#introNext').textContent = step === tour.length - 1 ? 'Done' : 'Next';
  $('#introSkip').textContent = tourWhole ? 'Skip' : 'Close';
  $('#introSkip').hidden = step === tour.length - 1;
  // The whole tour ends with a way straight into bringing a calendar in.
  $('#introGuide').hidden = !(tourWhole && step === tour.length - 1);
  if (!$('#introDialog').open) $('#introDialog').showModal();
  $('#introTitle').focus();
}
function endIntro() {
  prefs.introSeen = true; savePrefs();
  if ($('#introDialog').open) $('#introDialog').close();
  // Back to where the person was before the tour moved the app around.
  if (tourReturn !== null && location.hash !== tourReturn) location.hash = tourReturn || '#overview';
  tourReturn = null;
}

// --- "Already have a calendar?": steps for bringing one in from another app -------------------
let guideAt = '';
function openGuide(id = '') {
  guideAt = GUIDES.some(guide => guide.id === id && shown(guide.section)) ? id : '';
  renderGuide();
  if (!$('#guideDialog').open) $('#guideDialog').showModal();
  $('#guideDialog').scrollTop = 0;
  $('#guideTitle').focus();
}
function renderGuide() {
  const guide = GUIDES.find(item => item.id === guideAt);
  if (!guide) {
    $('#guideTitle').textContent = 'Where is your calendar now?';
    $('#guideBody').innerHTML = `<p class="sync-hint">Pick where you keep it and you get the steps, one at a time. Everything is read on this device, and you see what was found before anything is added.</p>
      <div class="guide-choices">${GUIDES.filter(item => shown(item.section)).map(item => `<button class="guide-choice" type="button" data-guide="${item.id}"><strong>${item.name}</strong><small>${item.hint}</small></button>`).join('')}</div>`;
    return;
  }
  $('#guideTitle').textContent = guide.title;
  $('#guideBody').innerHTML = `<ol class="guide-steps">${guide.steps.map(step => `<li>${step}</li>`).join('')}</ol>
    ${guide.notes.map(note => `<p class="sync-hint">${note}</p>`).join('')}
    <div class="button-row"><button class="primary-button" type="button" data-guide-go="go">${guide.go.label}</button>${guide.also ? `<button class="secondary-button" type="button" data-guide-go="also">${guide.also.label}</button>` : ''}<button class="secondary-button" type="button" data-guide="">Somewhere else</button></div>`;
}
/** Leaves the guide for the page that finishes the job, with the file chooser or paste box ready. */
function guideGo(which) {
  const step = GUIDES.find(item => item.id === guideAt)?.[which];
  if (!step) return;
  $('#guideDialog').close();
  location.hash = `#${step.hash}`;
  if (step.does === 'canvasFile') $('#fileInput').click();
  else if (step.does === 'lifeFile') $('#lifeFileInput').click();
  else setTimeout(() => { $('#pasteInput').scrollIntoView({ block: 'center' }); $('#pasteInput').focus(); }, 300);
}

// --- Backup and restore ------------------------------------------------------------------------
function saveFile(file) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}
async function downloadBackup() {
  const file = new File([buildBackup(state, APP_VERSION)], backupName(), { type: 'application/json' });
  // Phones: the share sheet offers "Save to Files". Elsewhere: an ordinary download.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Calendar Compass backup' }); return; }
    catch (error) { if (error?.name === 'AbortError') return; }
  }
  saveFile(file);
  toast(`Backup saved as ${file.name}. Keep it somewhere safe.`, '', 6000);
}
let pendingBackup = null;
async function openBackup(file) {
  if (file.size > BACKUP_LIMIT) return toast('That file is too large to be a backup from this app.', '', 7000);
  try { pendingBackup = readBackup(await file.text()); }
  catch (error) { return toast(error.message, '', 9000); }
  const { counts, savedAt } = pendingBackup;
  const total = counts.canvas + counts.life;
  if (!total) { pendingBackup = null; return toast('That backup is empty, so there is nothing to restore.', '', 6000); }
  const parts = [counts.canvas ? plural(counts.canvas, 'assignment') : '', counts.life ? plural(counts.life, 'Life item') : ''].filter(Boolean).join(' and ');
  $('#backupSummary').textContent = `${savedAt ? `Saved ${new Date(savedAt).toLocaleString([], { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}. ` : ''}It holds ${parts}, ${counts.done} of them finished.`;
  $('#backupSyncNote').hidden = !sync.signedIn();
  $('#backupDialog').showModal();
  $('#backupTitle').focus();
}
function applyBackup() {
  if (!pendingBackup) return;
  const result = restoreBackup(state, pendingBackup.state);
  pendingBackup = null;
  $('#backupDialog').close();
  if (!result.restored) return toast('Nothing to restore: everything in that backup is already here.', '', 6000);
  state.tasks = result.tasks;
  state.meta = result.meta;
  saveState();
  render();
  toast(`Restored ${plural(result.restored, 'thing')} from the backup.`, '', 6000);
}

// --- When something goes wrong that nobody planned for ------------------------------------------
let lastAlarm = 0;
function alarm(problem) {
  // A dropped connection is ordinary and sync reports it itself; this is for the app's own faults.
  if (!(problem instanceof Error) || /fetch|network|load failed|abort/i.test(`${problem.name} ${problem.message}`)) return;
  if (Date.now() - lastAlarm < 30000) return;
  lastAlarm = Date.now();
  toast('Something went wrong just then. What you have saved is safe. If the page looks stuck, reload it, and please send feedback from Settings so it can be fixed.', '', 10000);
}
addEventListener('error', event => alarm(event.error));
addEventListener('unhandledrejection', event => alarm(event.reason));

// --- Feedback ---------------------------------------------------------------------
function openFeedback() {
  const gate = !sync.available ? 'Feedback is sent through sync, which is not set up in this copy of the app.'
    : !sync.signedIn() ? 'Sign in first, so your feedback can be followed up and nobody can flood the form. It takes a minute and is free.' : '';
  $('#feedbackGate').textContent = gate;
  $('#feedbackGate').hidden = !gate;
  $('#feedbackSignIn').hidden = !gate || !sync.available;
  $('#feedbackFields').hidden = Boolean(gate);
  $('#feedbackStatus').textContent = '';
  $('#feedbackDialog').showModal();
}
async function sendFeedback() {
  const rating = Number(new FormData($('#feedbackForm')).get('rating'));
  const message = $('#feedbackMessage').value.trim();
  if (!rating || !message) { $('#feedbackStatus').textContent = 'Choose a rating and write a short message.'; return; }
  $('#feedbackStatus').textContent = 'Sending…';
  try {
    await sync.sendFeedback({ rating, kind: $('#feedbackKind').value, message: message.slice(0, 2000), app_version: APP_VERSION });
  } catch (error) {
    $('#feedbackStatus').textContent = error?.status === 404 ? 'Feedback is not switched on yet. Please tell the person who shared the app with you.'
      : /limit/i.test(error?.message || '') ? 'You have sent several messages today. Please try again tomorrow.'
      : error?.status && error.status < 500 ? 'That could not be sent. Please try again in a moment.'
      : `${connectionMessage()} Your message is still here.`;
    return;
  }
  $('#feedbackForm').reset();
  $('#feedbackDialog').close();
  toast('Thank you. Your feedback was sent.');
}

// --- Choosing your own colors -------------------------------------------------------
let draft = null; // the colors in the chooser, not used anywhere until they are kept
function renderThemeChoice() {
  const select = $('#themeSelect'), own = select.querySelector('[value="own"]');
  if (prefs.colors && !own) select.add(new Option('My own colors', 'own'));
  if (!prefs.colors) own?.remove();
  select.value = prefs.theme;
  $('#openColors').textContent = prefs.colors ? 'Change my colors' : 'Choose my own colors';
}
function openColors() {
  stopTrying();
  // Start from what is on the screen now.
  const dark = document.documentElement.dataset.theme === 'dark' || (prefs.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  draft = prefs.colors || (dark ? { bg: '#0c1522', main: '#ece6d9', accent: '#d9ac52' } : { bg: '#f3eee3', main: '#14223a', accent: '#b28026' });
  $('#colorsReset').hidden = !prefs.colors;
  renderColors();
  $('#colorsDialog').showModal();
  $('#colorsDialog').scrollTop = 0;
  $('#colorsTitle').focus();
}
function renderColors() {
  $('#colorSets').innerHTML = COLOR_SETS.map((set, index) => `<button type="button" class="color-set" data-set="${index}" aria-pressed="${sameColors(set, draft)}"><span class="color-dots" aria-hidden="true"><i style="background:${set.bg}"></i><i style="background:${set.main}"></i><i style="background:${set.accent}"></i></span>${set.name}</button>`).join('');
  for (const input of document.querySelectorAll('[data-color]')) input.value = draft[input.dataset.color];
  paintSample();
}
function paintSample() {
  for (const [name, value] of Object.entries(palette(draft).vars)) $('#colorSample').style.setProperty(name, value);
  for (const button of document.querySelectorAll('[data-set]')) button.setAttribute('aria-pressed', String(sameColors(COLOR_SETS[button.dataset.set], draft)));
}
function keepColors() {
  prefs.colors = draft; prefs.theme = 'own';
  savePrefs(); stopTrying(); renderThemeChoice();
  if ($('#colorsDialog').open) $('#colorsDialog').close();
  toast('Your colors are on. Change them any time in Settings.');
}
/** Shows the colors on the real app, with a bar to keep them or go back. Nothing is saved yet. */
function tryColors() {
  $('#colorsDialog').close();
  applyTheme(draft);
  $('#tryBar').hidden = false;
  $('#tryKeep').focus({ preventScroll: true });
}
function stopTrying() { $('#tryBar').hidden = true; applyTheme(); }

// --- Wiring -----------------------------------------------------------------------
applyTheme();
applyEffects();
{
  const chart = document.createElement('div');
  chart.className = 'chart-bg';
  chart.setAttribute('aria-hidden', 'true');
  chart.innerHTML = chartBackdrop();
  document.body.prepend(chart);
}
const now = new Date();
$('#todayLabel').textContent = now.toLocaleDateString([], { weekday: 'long' });
$('#todayDate').textContent = now.toLocaleDateString([], { month: 'short', day: 'numeric' });
renderThemeChoice();
$('#effectsToggle').checked = prefs.effects;
$('#askTimeToggle').checked = prefs.timeQuestion;
$('#leadSelect').value = prefs.lead;
$('#openOnSelect').value = prefs.openOn;
$('#showCanvasToggle').checked = prefs.showCanvas;
$('#showLifeToggle').checked = prefs.showLife;

$('#fileInput').addEventListener('change', e => {
  if (e.target.files[0]) importFile(e.target.files[0]);
  e.target.value = ''; // allow choosing the same file name again
});
$('#themeSelect').addEventListener('change', e => { prefs.theme = e.target.value; savePrefs(); stopTrying(); });
$('#openColors').addEventListener('click', openColors);
$('#listNames').addEventListener('click', e => {
  const chip = e.target.closest('[data-list-name]');
  if (!chip) return;
  $('#itemList').value = chip.dataset.listName;
  $('#itemList').dispatchEvent(new Event('input', { bubbles: true }));
});
$('#itemList').addEventListener('input', markList);
$('#colorSets').addEventListener('click', e => {
  const set = COLOR_SETS[e.target.closest('[data-set]')?.dataset.set];
  if (!set) return;
  draft = readColors(set);
  for (const input of document.querySelectorAll('[data-color]')) input.value = draft[input.dataset.color];
  paintSample();
});
for (const input of document.querySelectorAll('[data-color]')) input.addEventListener('input', () => { draft = readColors({ ...draft, [input.dataset.color]: input.value }) || draft; paintSample(); });
$('#colorsKeep').addEventListener('click', keepColors);
$('#colorsTry').addEventListener('click', tryColors);
$('#colorsReset').addEventListener('click', () => {
  prefs.colors = null; prefs.theme = 'auto';
  savePrefs(); stopTrying(); renderThemeChoice();
  $('#colorsDialog').close();
  toast('Back to the original colors.');
});
$('#tryKeep').addEventListener('click', keepColors);
$('#tryBack').addEventListener('click', () => { stopTrying(); $('#colorsDialog').showModal(); });
$('#effectsToggle').addEventListener('change', e => { prefs.effects = e.target.checked; savePrefs(); applyEffects(); });
$('#askTimeToggle').addEventListener('change', e => { prefs.timeQuestion = e.target.checked; savePrefs(); renderInsights(); });
$('#leadSelect').addEventListener('change', e => { prefs.lead = e.target.value; savePrefs(); });
$('#openOnSelect').addEventListener('change', e => { prefs.openOn = e.target.value; savePrefs(); });
for (const [id, key, other] of [['#showCanvasToggle', 'showCanvas', '#showLifeToggle'], ['#showLifeToggle', 'showLife', '#showCanvasToggle']]) {
  $(id).addEventListener('change', e => {
    // One section always stays on.
    if (!e.target.checked && !$(other).checked) { e.target.checked = true; toast('Keep at least one section switched on.'); return; }
    prefs[key] = e.target.checked;
    if (!shown(prefs.openOn)) { prefs.openOn = 'overview'; $('#openOnSelect').value = 'overview'; }
    savePrefs(); render();
  });
}
$('#insightScope').addEventListener('change', renderInsights);
$('#remindersButton').addEventListener('click', exportReminders);
$('#timeSkip').addEventListener('click', hideTimeCard);
$('#openSync').addEventListener('click', () => $('#syncButton').click());
for (const section of ['canvas', 'life']) {
  $(`#${section}Search`).addEventListener('input', () => renderList(section));
  $(`#${section}Filter`).addEventListener('change', () => renderList(section));
  $(`#${section}Group`).addEventListener('change', e => { listGroup[section] = e.target.value; renderList(section); });
}
document.addEventListener('click', e => {
  const other = e.target.closest('[data-took-other]');
  if (other) { hideTimeCard(); openItemDialog(other.dataset.tookOther, 'Took'); return; }
  const complete = e.target.closest('[data-complete], .complete-action');
  if (complete) toggleComplete(complete.dataset.complete || complete.dataset.uid, complete);
  const edit = e.target.closest('[data-edit]'); if (edit) openItemDialog(edit.dataset.edit);
  if (e.target.closest('[data-undo]')) { if (typeof toastUndo === 'function') toastUndo(); else if (metaComplete(state.meta, toastUndo)) toggleComplete(toastUndo); return; }
  const restore = e.target.closest('[data-restore]'); if (restore) { toggleRemoved(restore.dataset.restore); return; }
  const old = e.target.closest('[data-old]'); if (old) { oldWorkAction(old.dataset.old); return; }
  const day = e.target.closest('[data-day]'); if (day) { pickDay(day.dataset.day); return; }
  const show = e.target.closest('[data-show]');
  if (show) { const filter = $(`#${show.dataset.showIn}Filter`); filter.value = show.dataset.show; renderList(show.dataset.showIn); filter.focus(); return; }
  const took = e.target.closest('[data-took]'); if (took) recordTime(took.dataset.tookUid, Number(took.dataset.took));
  const calendar = e.target.closest('[data-calendar]'); if (calendar) toggleCalendar(calendars[Number(calendar.dataset.calendar)]);
  // With one list showing on All items, new things start out in that list.
  if (e.target.closest('[data-add-item]')) openItemDialog('', '', { list: currentRoute().page === 'items' ? listGroup.life : '' });
  const starter = e.target.closest('[data-starter]');
  if (starter) { openItemDialog('', '', { list: starter.dataset.starter }); return; }
  const group = e.target.closest('[data-open-group]');
  if (group) { openGroup(group.dataset.section, group.dataset.openGroup); return; }
  if (calendarClick(e)) return;
  const guide = e.target.closest('[data-guide]');
  if (guide) { openGuide(guide.dataset.guide); return; }
  const guideStep = e.target.closest('[data-guide-go]');
  if (guideStep) { guideGo(guideStep.dataset.guideGo); return; }
  const help = e.target.closest('[data-help]');
  if (help) { startTour(help.dataset.help); return; }
  const chip = e.target.closest('[data-focus-group], [data-focus-picks], [data-focus-clear]');
  if (chip) changeFocus(chip);
  const close = e.target.closest('[data-close]'); if (close) close.closest('dialog').close();
});
// Remember which folded parts are open, so they stay that way after a tick.
document.addEventListener('toggle', e => {
  const key = e.target.dataset?.fold;
  if (key) unfolded[e.target.open ? 'add' : 'delete'](key);
}, true);
for (const name of ['Effort', 'Took']) {
  $(`#item${name}`).addEventListener('change', e => {
    const other = e.target.value === 'other';
    $(`#item${name}OtherWrap`).hidden = !other;
    if (other) $(`#item${name}Other`).focus();
  });
}
$('#itemUseCanvas').addEventListener('click', () => {
  const task = state.tasks.find(t => t.uid === $('#itemUid').value);
  if (!task?.canvasDue) return;
  const official = whenFields(task.canvasDue, false);
  $('#itemDate').value = official.date;
  $('#itemTime').value = official.time;
  $('#itemCanvasText').textContent = 'Set back to the Canvas date. Choose Save to keep it.';
  $('#itemUseCanvas').hidden = true;
  $('#itemDate').focus();
});
$('#itemEvent').addEventListener('change', eventFields);
$('#itemName').addEventListener('input', readTyped);
$('#itemExact').addEventListener('click', () => { typedOff = true; readTyped(); $('#itemName').focus(); });
// Whatever the person sets by hand stays as they set it, and the line under the name keeps up.
for (const id of ['itemDate', 'itemTime', 'itemEnd', 'itemRepeat', 'itemList', 'itemEvent', 'itemEffort']) {
  for (const type of ['input', 'change']) $(`#${id}`).addEventListener(type, () => { touched.add(id); clearClash(); markDay(); showTyped(); });
}
$('#lifeFileInput').addEventListener('change', e => {
  if (e.target.files[0]) readLifeFile(e.target.files[0]);
  e.target.value = '';
});
$('#pasteRead').addEventListener('click', readPaste);
$('#importAdd').addEventListener('click', addImport);
$('#importCancel').addEventListener('click', () => showImport(null));
$('#importListName').addEventListener('input', e => { if (pendingImport) pendingImport.list = e.target.value; });
$('#importList').addEventListener('click', e => {
  const button = e.target.closest('[data-import]');
  if (button) toggleImport(lifeImports[Number(button.dataset.import)]);
});
$('#manageLists').addEventListener('click', () => { listsMode = null; renderLists(); $('#listsDialog').showModal(); });
$('#listsBody').addEventListener('click', listsClick);
$('#listsBody').addEventListener('submit', e => { e.preventDefault(); moveList(e.target.dataset.list, e.target.querySelector('input').value); });
$('#itemRemove').addEventListener('click', () => { $('#itemDialog').close(); toggleRemoved($('#itemUid').value); });
$('#itemCopy').addEventListener('click', () => { $('#itemDialog').close(); copyItem($('#itemUid').value); });
$('#itemForm').addEventListener('submit', e => { e.preventDefault(); saveItem(); });
$('#introNext').addEventListener('click', () => (introAt === tour.length - 1 ? endIntro() : showIntro(introAt + 1)));
$('#introBack').addEventListener('click', () => showIntro(Math.max(0, introAt - 1)));
$('#introSkip').addEventListener('click', endIntro);
$('#introGuide').addEventListener('click', () => { endIntro(); openGuide(); });
$('#introDialog').addEventListener('close', endIntro);
$('#replayIntro').addEventListener('click', () => startTour());
$('#openFeedback').addEventListener('click', openFeedback);
$('#feedbackForm').addEventListener('submit', e => { e.preventDefault(); sendFeedback(); });
$('#feedbackSignIn').addEventListener('click', () => { $('#feedbackDialog').close(); $('#syncButton').click(); });
$('#resetButton').addEventListener('click', async () => {
  const question = sync.signedIn()
    ? 'Sign out and remove everything from this device? The copy in your sync account is kept.'
    : 'Remove everything you have added and all progress from this device?';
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
window.addEventListener('hashchange', changePage);
if ('serviceWorker' in navigator) {
  // A new version downloads in the background; say so, instead of leaving people on the old one.
  const hadVersion = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadVersion) $('#updateBar').hidden = false; });
  navigator.serviceWorker.register('./sw.js').then(registration => {
    // An installed app can stay open for days: look for a new version whenever it comes back into view.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') registration.update().catch(() => {}); });
  }).catch(() => {});
}
$('#updateNow').addEventListener('click', () => location.reload());
$('#aboutVersion').textContent = APP_VERSION;
$('#aboutFeedback').addEventListener('click', openFeedback);
$('#backupSave').addEventListener('click', downloadBackup);
$('#backupOpen').addEventListener('click', () => $('#backupFile').click());
$('#backupFile').addEventListener('change', e => { if (e.target.files[0]) openBackup(e.target.files[0]); e.target.value = ''; });
$('#backupRestore').addEventListener('click', applyBackup);
render();
const sync = initSync({ state, persist, render });
if ($('#syncButton').hidden) {
  $('#openSync').hidden = true;
  $('#syncSummary').textContent = 'Sync is not set up in this copy of Calendar Compass. Everything stays on this device.';
}
if (!prefs.introSeen) startTour();
