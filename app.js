import { parseIcs } from './ics-parser.js';
import {
  DAY_MS, addItem, addNextOccurrence, applyFocus, buildWeekPlan, changeDue, daysUntil, dropNextOccurrence, eventMinutes, findClashes, isEvent, editItem, effortOf, finishedThisWeek, groupByWeek, hasDate,
  isPastDue, isPinned, learnFactors, dayKey, monthGrid, listCalendars, listLists, mergeImport, migrateState, picksProgress, rankByPriority, safeUrl,
  removeList, renameList, repeatKind, setCalendarDeleted, setDeleted, updateMeta,
  weekProgress, isComplete as metaComplete, isOverdue as taskOverdue
} from './planner.js';
import { parseQuickAdd, repeatWords } from './quickadd.js';
import { listImports, mergeLifeImport, readCalendarFile, readCsv, readLines, setImportDeleted } from './life-import.js';
import { GUIDES } from './guide.js';
import { BACKUP_LIMIT, backupName, buildBackup, readBackup, restoreBackup } from './backup.js';
import { chartBackdrop, crackOpacity, miniCompass, movingPiece, pieceProgress, pieceSpot, repairCompass, setRepair } from './compass.js';
import { initSync } from './sync-ui.js';
import { courseTime, estimateAccuracy, finished, onTimeRate, streak, weeklyCompletions } from './insights.js';
import { buildReminderCalendar } from './reminders.js';

const STORAGE_KEY = 'canvas-compass-v1';
const PREFS_KEY = 'canvas-compass-prefs';
const APP_VERSION = '1.4.2';
// Each main tab and the pages inside it; the first page is the one a bare link opens.
const ROUTES = { overview: ['home', 'calendar'], canvas: ['plan', 'calendar', 'assignments', 'calendars'], life: ['plan', 'calendar', 'items', 'import'], insights: ['home'], settings: ['home'] };
// Links saved before the app had sections still land somewhere sensible.
const OLD_LINKS = { today: 'canvas', assignments: 'canvas/assignments', calendars: 'canvas/calendars' };
const NAMES = { overview: 'Overview', canvas: 'Canvas Compass', life: 'Life Compass', insights: 'Insights', settings: 'Settings' };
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
  return {
    theme: ['light', 'dark'].includes(saved.theme) ? saved.theme : 'auto',
    effects: saved.effects !== false,
    askTime: saved.askTime !== false,
    lead: ['evening', 'day', 'hours'].includes(saved.lead) ? saved.lead : 'evening',
    minutes: [60, 120, 180, 240, 360].includes(saved.minutes) ? saved.minutes : 120,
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
function applyTheme() {
  if (prefs.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = prefs.theme;
}
const calm = () => reducedMotion.matches || !prefs.effects;
/** Lets the stylesheet stop its own movement (the chart behind the pages, the loose needle) when effects are off. */
function applyEffects() { document.documentElement.classList.toggle('calm', !prefs.effects); }

const shown = section => (section === 'canvas' ? prefs.showCanvas : prefs.showLife);
function activeTasks() { return state.tasks.filter(task => !task.deleted && shown(task.section)); }
/** Tasks for one plan: 'canvas', 'life', or 'all' (every section that is switched on). */
function scoped(scope) { return activeTasks().filter(task => scope === 'all' || task.section === scope); }
let planMinutes = prefs.minutes;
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
  if (!hasDate(task)) return 'No date';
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
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function escapeHtml(value = '') {
  return value.replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const shortDay = time => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' });

// --- Pins and focus -----------------------------------------------------------------
const PIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l-1 6 3.5 3.5V14h-11v-1.5L10 9z"/><path d="M12 14v7"/></svg>';
function pinHtml(task) {
  const on = isPinned(state.meta, task.uid);
  return `<button class="pin-button" type="button" data-pin="${escapeHtml(task.uid)}" aria-pressed="${on}" aria-label="${on ? 'Unpin' : 'Pin'} ${escapeHtml(task.title)}" title="${on ? 'One of your picks. Tap to unpin.' : 'Pin as one of your picks'}">${PIN_ICON}</button>`;
}
const EDIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
const MORE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
const editHtml = task => `<button class="pin-button edit-button" type="button" data-edit="${escapeHtml(task.uid)}" aria-label="Edit ${escapeHtml(task.title)}" title="Edit date, time needed and notes">${EDIT_ICON}</button>`;
const moreHtml = task => `<button class="pin-button more-button" type="button" data-menu="${escapeHtml(task.uid)}" aria-haspopup="menu" aria-expanded="false" aria-label="More options for ${escapeHtml(task.title)}" title="More options">${MORE_ICON}</button>`;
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
  const picksChip = `<button type="button" class="chip picks" data-focus-picks data-scope="${scope}" aria-pressed="${focus.picks}">${PIN_ICON}My picks only${picks.total ? ` <small>${picks.done} of ${picks.total} done</small>` : ''}</button>`;
  const active = focus.groups.length > 0 || focus.picks;
  let line = '';
  if (focus.picks && !picks.total) {
    line = 'Nothing is pinned yet. Tap the pin beside any item to make it one of your picks.';
  } else if (active) {
    const mine = weekProgress(applyFocus(tasks, state.meta, focus, key), state.meta);
    const what = [...focus.groups.map(name => groupLabel(scope, name)), ...(focus.picks ? ['my picks'] : [])].join(', ');
    line = `<strong>${escapeHtml(what[0].toUpperCase() + what.slice(1))}:</strong> ${mine.total ? `${mine.done} of ${mine.total} done this week` : 'nothing due this week'}.`
      + (week.total ? ` The compass counts all ${plural(week.total, WORDS[scope])} due this week.` : '');
  }
  return `<section class="focus-bar" aria-label="Choose what this plan shows">
      <div class="chips"><span class="eyebrow">Show</span>${chips}${picksChip}${active ? `<button type="button" class="link-button" data-focus-clear data-scope="${scope}">Clear</button>` : ''}</div>
      ${line ? `<p class="focus-line" role="status">${line}</p>` : ''}
    </section>`;
}
/** Everything ticked off since Monday, each with a way back. */
function finishedHtml(tasks) {
  const done = finishedThisWeek(tasks, state.meta);
  if (!done.length) return '';
  const rows = done.slice(0, 8).map(task => `<div class="plan-row"><span class="plan-dot" style="--course:${courseColor(task.course)}"></span><div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.course)} · finished ${new Date(state.meta[task.uid].completedAt).toLocaleDateString([], { weekday: 'long' })}</small></div><button class="secondary-button small" type="button" data-putback="${escapeHtml(task.uid)}" aria-label="Put back ${escapeHtml(task.title)}">Put back</button>${moreHtml(task)}</div>`).join('');
  const more = done.length > 8 ? `<p class="view-copy plan-note">And ${done.length - 8} more. Find them on the list page with the filter set to Completed.</p>` : '';
  return `<div class="daily-plan finished-week"><h3>Finished this week<span>${done.length}</span></h3><p class="view-copy plan-note">Ticked the wrong one? Put it back and it returns to your plan.</p>${rows}${more}</div>`;
}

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
  $('#quickForm').hidden = page === 'import';
  const mark = (el, on) => (on ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current'));
  for (const tab of document.querySelectorAll('[data-tab]')) mark(tab, tab.dataset.tab === view);
  for (const tab of document.querySelectorAll('[data-subtab]')) mark(tab, tab.dataset.subtab === `${view}/${page}`);
}
let lastRoute = '';
function route() {
  const next = currentRoute();
  showView(next);
  const key = `${next.view}/${next.page}`;
  document.title = next.view === 'overview' ? 'Calendar Compass' : `${NAMES[next.view]} · Calendar Compass`;
  if (key === lastRoute) return;
  // The page being opened settles into place, a part at a time.
  for (const el of document.querySelectorAll('.enter, .enter-zoom')) el.classList.remove('enter', 'enter-zoom');
  if (lastRoute && !calm()) {
    const viewEl = document.querySelector(`[data-view="${next.view}"]`), before = lastRoute.split('/')[0], order = Object.keys(ROUTES);
    if (before !== next.view) {
      // Another main tab: its button swells up towards you until it fills the screen, then opens into the page.
      viewEl.classList.add('enter-zoom');
      tabZoom(next.view, order.indexOf(next.view) > order.indexOf(before) ? 'right' : 'left');
    } else (viewEl.querySelector(`[data-sub="${next.page}"]`) || viewEl).classList.add('enter');
  }
  // Tell keyboard and screen-reader users the page changed by moving focus to its heading.
  if (lastRoute) {
    scrollTo(0, 0);
    const heading = document.querySelector(`[data-view="${next.view}"] h1`);
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }
  lastRoute = key;
}
let roseTurn = 0; // how far tab changes have turned the chart's rose, in degrees
/** A change of main tab: the tapped tab grows from where it sits until it covers the screen, its icon coming forward, then clears to show the page. */
function tabZoom(view, side) {
  for (const old of document.querySelectorAll('.tab-zoom, .tab-zoom-icon')) old.remove();
  const tab = document.querySelector(`[data-tab="${view}"]`);
  const box = tab?.getBoundingClientRect();
  if (box && box.width) {
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    // Big enough to reach the farthest corner from the tab.
    const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 20;
    const disc = document.createElement('div');
    disc.className = 'tab-zoom';
    disc.setAttribute('aria-hidden', 'true');
    Object.assign(disc.style, { left: `${x - reach}px`, top: `${y - reach}px`, width: `${reach * 2}px`, height: `${reach * 2}px` });
    const icon = document.createElement('div');
    icon.className = 'tab-zoom-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = tab.querySelector('svg')?.outerHTML || '';
    Object.assign(icon.style, { left: `${x - 12}px`, top: `${y - 12}px` });
    document.body.append(disc, icon);
    const small = Math.max(box.width, box.height) / 2 / reach;
    disc.animate([
      { transform: `scale(${small})`, opacity: 1 },
      { transform: 'scale(1)', opacity: 1, offset: .55 },
      { transform: 'scale(1)', opacity: 0 }
    ], { duration: 600, easing: 'cubic-bezier(.3, 0, .2, 1)', fill: 'forwards' }).finished.then(() => disc.remove(), () => disc.remove());
    icon.animate([
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${innerWidth / 2 - x}px, ${innerHeight / 2 - y}px) scale(6)`, opacity: 1, offset: .55 },
      { transform: `translate(${innerWidth / 2 - x}px, ${innerHeight / 2 - y}px) scale(11)`, opacity: 0 }
    ], { duration: 600, easing: 'cubic-bezier(.3, 0, .2, 1)', fill: 'forwards' }).finished.then(() => icon.remove(), () => icon.remove());
  }
  const rose = document.querySelector('.chart-rose-wrap');
  if (rose) { roseTurn += side === 'right' ? 50 : -50; rose.style.rotate = `${roseTurn}deg`; }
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
  const both = prefs.showCanvas && prefs.showLife;
  $('#insightScopeField').hidden = !both;
  if (!both) $('#insightScope').value = 'all';
}
const hours = minutes => (minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 6) / 10}h`);

// --- Drawing ----------------------------------------------------------------------
function render() {
  closeMenu();
  applySections();
  route();
  $('#welcome').hidden = scoped('all').length > 0;
  $('#importPanel').hidden = scoped('canvas').length > 0;
  $('#lifeEmpty').hidden = scoped('life').length > 0;
  for (const scope of ['all', 'canvas', 'life']) renderPlan(scope);
  renderList('canvas');
  renderList('life');
  renderCalendars();
  renderImports();
  for (const scope of Object.keys(CAL_IDS)) renderCalendar(scope);
  renderInsights();
  $('#listNames').innerHTML = [...new Set(state.tasks.filter(task => task.section === 'life').map(task => task.course))].sort()
    .map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
}

// This week's compass: in pieces on Monday, mended piece by piece as things get ticked off.
const lastRepair = {};
function weekBandHtml(scope, week, fraction) {
  const word = WORDS[scope];
  const left = week.total - week.done;
  const day = time => new Date(time).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const title = !week.total ? 'Nothing due this week'
    : left ? `<strong>${week.done}</strong> of <strong>${week.total}</strong> done this week`
    : `All <strong>${week.total}</strong> done this week`;
  const copy = !week.total ? 'Your compass is in one piece. Anything dated this week will appear here.'
    : left ? `${plural(left, word)} to go. Each one you finish puts a piece of the compass back.`
    : 'Compass repaired. A new week starts on Monday.';
  const label = week.total ? `${week.done} of ${plural(week.total, word)} done this week` : 'Nothing due this week';
  return `<section class="week-band" aria-label="This week">
      <div class="week-compass">${repairCompass(fraction, label)}</div>
      <div>
        <p class="eyebrow">This week · ${day(week.start)} to ${day(week.end - 1)}</p>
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
 * Moves a drawn compass from one point of its repair to another, with the full show when it
 * is being mended: a jolt, sparks where the piece moved, a ring of light, and the needle kicked
 * round. A piece that lands flashes, a crack that closes glows, and the last piece sets it all off.
 */
function hitCompass(svg, from, to) {
  const landed = [...svg.querySelectorAll('[data-piece]')].filter(el => pieceProgress(from, Number(el.dataset.piece)) < 1 && pieceProgress(to, Number(el.dataset.piece)) === 1);
  const sealed = [...svg.querySelectorAll('[data-crack]')].filter(el => crackOpacity(from, Number(el.dataset.crack)) > 0 && crackOpacity(to, Number(el.dataset.crack)) === 0);
  setRepair(svg, to);
  if (to <= from || calm()) return;
  for (const el of landed) el.classList.add('seated');
  for (const el of sealed) el.classList.add('sealing');
  svg.classList.remove('hit');
  void svg.getBoundingClientRect(); // so the jolt plays again on a second tick straight after the first
  svg.classList.add('hit');
  const box = svg.getBoundingClientRect(), spot = pieceSpot(movingPiece(to));
  burst(box.left + box.width * spot.x, box.top + box.height * spot.y, landed.length ? 16 : 9, SPARKS, Math.max(.45, box.width / 240));
  setTimeout(() => {
    svg.classList.remove('hit');
    for (const el of [...landed, ...sealed]) el.classList.remove('seated', 'sealing');
  }, 1300);
  if (to === 1) {
    svg.classList.add('mended');
    setTimeout(() => { if (svg.isConnected) { const now = svg.getBoundingClientRect(); burst(now.left + now.width / 2, now.top + now.height / 2, 34, undefined, 1.7); } }, 1500);
  }
}
/**
 * When something is ticked and no compass is in view, a small one appears in the corner
 * for a moment and takes the hit there, so the repair is never out of sight.
 */
function popCompass(from, to) {
  if (calm() || to <= from) return;
  const real = [...document.querySelectorAll('.week-band .repair')].find(el => !el.closest('[hidden]'));
  const box = real?.getBoundingClientRect();
  if (box && box.bottom > 70 && box.top < innerHeight - 50) return;
  if (real && to === 1) return; // the page glides to its own compass for the finish
  document.querySelector('.compass-pop')?.remove();
  const pop = document.createElement('div');
  pop.className = 'compass-pop';
  pop.setAttribute('aria-hidden', 'true');
  pop.innerHTML = repairCompass(from);
  document.body.append(pop);
  const svg = pop.firstElementChild;
  setTimeout(() => { if (svg.isConnected) hitCompass(svg, from, to); }, 280);
  const stay = to === 1 ? 4200 : 2100;
  setTimeout(() => pop.classList.add('leaving'), stay);
  setTimeout(() => pop.remove(), stay + 400);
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

const TIME_OPTIONS = [[60, '1 hour'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours'], [360, '6 hours']];
/** One plan: the numbers, the next move, the week, and what it is made of. */
function renderPlan(scope) {
  const root = $(`#plan${scope[0].toUpperCase()}${scope.slice(1)}`);
  const tasks = scoped(scope);
  root.hidden = !tasks.length;
  if (!tasks.length) { root.innerHTML = ''; return; }

  const now = Date.now(), nextWeek = now + 7 * DAY_MS;
  const open = tasks.filter(task => !isComplete(task));
  const dueSoon = open.filter(task => +new Date(task.due) <= nextWeek);
  const completed = tasks.length - open.length;
  const action = scope === 'canvas' ? '<label class="text-button" for="fileInput">Import updated file</label>'
    : scope === 'life' ? '<button class="text-button" type="button" data-add-item>Add item</button>' : '';
  const week = weekProgress(tasks, state.meta, now);
  // The focus buttons narrow the next move and the schedule. The compass and the numbers do not change.
  const focus = focusFor(scope, tasks);
  const focused = focus.groups.length > 0 || focus.picks;
  const inView = applyFocus(tasks, state.meta, focus, groupOf(scope));
  const openInView = inView.filter(task => !isComplete(task));
  root.innerHTML = `
    ${weekBandHtml(scope, week, week.total ? week.done / week.total : 1)}
    ${focusBarHtml(scope, tasks, focus, week)}
    <div class="summary-grid">
      <article class="summary-card"><span>Due in 7 days</span><strong>${dueSoon.filter(task => +new Date(task.due) >= now).length}</strong></article>
      <article class="summary-card"><span>Workload</span><strong>${hours(dueSoon.reduce((sum, task) => sum + effort(task), 0))}</strong></article>
      <article class="summary-card good">
        <span>Completed</span><strong class="completed-count">${completed}</strong>
        <div class="progress" role="img" aria-label="${Math.round((completed / tasks.length) * 100)} percent completed"><i style="width:${Math.round((completed / tasks.length) * 100)}%"></i></div>
      </article>
      <article class="summary-card warning"><span>Overdue</span><strong>${open.filter(isOverdue).length}</strong></article>
    </div>
    <div class="workspace-grid">
      <section class="panel focus-panel">
        <div class="panel-heading">
          <div class="heading-mark">${miniCompass(open.length > 0)}<div><p class="eyebrow">Smart priority</p><h2>Your next move</h2></div></div>
          ${action}
        </div>
        <div class="next-move">${nextMoveHtml(openInView, scope, focused)}</div>
        <div class="plan-settings">
          <label>Time per day
            <select class="time-select">${TIME_OPTIONS.map(([value, label]) => `<option value="${value}" ${value === planMinutes ? 'selected' : ''}>${label}</option>`).join('')}</select>
          </label>
        </div>
        ${weekHtml(openInView, scope)}
        ${finishedHtml(inView)}
      </section>
      <aside class="panel course-panel">${scope === 'all' ? sectionsHtml() : groupsHtml(tasks, scope)}</aside>
    </div>`;
  mendCompass(root, scope, week);
}

function nextMoveHtml(open, scope, focused = false) {
  const next = rankByPriority(open, state.meta)[0];
  if (!next && focused) return `<div class="empty-state">${miniCompass()}<strong>Nothing open in this view.</strong><p>Choose Clear above to see everything again.</p></div>`;
  if (!next) return `<div class="empty-state">${miniCompass()}<strong>Nothing on the horizon.</strong><p>You’re caught up${scope === 'all' ? '' : ' in this section'}. Nicely done.</p></div>`;
  const url = safeUrl(next.url);
  const reason = isEvent(next) ? (isOverdue(next) ? 'This has finished. Tick it off if it happened, or move it with the pencil.' : 'This happens at a set time, so the rest of the day is planned around it.')
    : isOverdue(next) ? 'This is overdue, so it gets first priority.'
    : !hasDate(next) ? 'Nothing with a date is waiting, so this is a good one to clear.'
    : daysUntil(next.due) <= 1 ? 'The deadline is close—make progress on this first.'
    : 'This has the strongest mix of urgency and estimated effort.';
  return `
    <div class="course-pill" style="--course:${courseColor(next.course)}">${escapeHtml(next.course)}</div>
    <h3>${escapeHtml(next.title)}</h3>
    <p class="due ${isOverdue(next) ? 'late' : ''}">${formatDue(next)} · ${isEvent(next) ? hours(eventMinutes(next)) : `about ${effort(next)} min`}</p>
    <p class="reason">${reason}</p>
    <div class="task-actions">
      ${url ? `<a class="secondary-button" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Canvas</a>` : ''}
      <button class="primary-button complete-action" data-uid="${escapeHtml(next.uid)}">Mark complete</button>
      <div class="row-tools">${pinHtml(next)}${editHtml(next)}${moreHtml(next)}</div>
    </div>`;
}

function weekHtml(open, scope) {
  const factors = learnFactors(state.tasks, state.meta);
  const plan = buildWeekPlan(open, state.meta, planMinutes, Date.now(), factors);
  const dayName = (iso, index) => index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const days = plan.days.map((day, index) => {
    if (!day.items.length && index > 0) return '';
    const rows = day.items.map(({ task, minutes, late, event }) =>
      `<div class="plan-row ${event ? 'event-row' : ''}"><span class="plan-dot" style="--course:${courseColor(task.course)}"></span><div><strong>${escapeHtml(task.title)}</strong><small>${event ? `${rangeText(task.due, task.ends)} · ` : ''}${escapeHtml(task.course)}${late ? ' · <span class="late">after its deadline</span>' : ''}${clashNote(task) ? ` · <span class="late">${escapeHtml(clashNote(task))}</span>` : ''}</small></div><div class="row-tools">${pinHtml(task)}${moreHtml(task)}</div><b>${event ? hours(minutes) : `${minutes} min`}</b></div>`
    ).join('');
    return `<h3>${dayName(day.date, index)}<span>${day.events ? `${hours(day.events)} at set times${day.planned > day.events ? ` · ${hours(day.planned - day.events)} work` : ''}` : `${hours(day.planned)} of ${hours(day.capacity)}`}</span></h3>${rows || '<p class="plan-free">Nothing planned. Enjoy it, or get ahead.</p>'}`;
  }).join('');

  let overload = '';
  if (plan.overloaded) {
    const names = plan.atRisk.slice(0, 3).map(item => `${escapeHtml(item.task.title)} (${hours(item.shortBy)} short)`).join(', ');
    overload = `<div class="overload" role="status"><strong>This week is overloaded.</strong> ${plural(plan.atRisk.length, WORDS[scope])} will not fit before the deadline at this pace: ${names}${plan.atRisk.length > 3 ? ', and more' : ''}. Add time per day, or start with those.</div>`;
  }
  const undated = open.filter(task => !hasDate(task)).length;
  const learned = Object.entries(factors.courses).filter(([name, factor]) => Math.abs(factor - 1) >= 0.1 && open.some(task => task.course === name));
  const times = factor => `${Math.round(factor * 10) / 10}×`;
  const parts = learned.map(([course, factor]) => `${escapeHtml(course)} takes about ${times(factor)} your estimates`);
  for (const section of scope === 'all' ? ['canvas', 'life'] : [scope]) {
    const factor = factors.sections[section] ?? 1;
    if (Math.abs(factor - 1) >= 0.1 && open.some(task => task.section === section)) parts.push(`${section === 'canvas' ? 'other schoolwork' : 'other everyday items'} ${section === 'canvas' ? 'takes' : 'take'} about ${times(factor)} your estimates`);
  }
  const notes = [
    undated ? `${plural(undated, 'item')} without a date ${undated === 1 ? 'is' : 'are'} not scheduled here; find ${undated === 1 ? 'it' : 'them'} under Items.` : '',
    parts.length ? `Minutes above are adjusted from the times you recorded: ${parts.join('; ')}.` : ''
  ].filter(Boolean).map(text => `<p class="view-copy plan-note">${text}</p>`).join('');
  return `${overload}<div class="daily-plan">${days}</div>${notes}`;
}

/** Overview only: a card for each section, leading into it. */
function sectionsHtml() {
  const card = section => {
    if (!shown(section)) return '';
    const tasks = scoped(section), open = tasks.filter(task => !isComplete(task));
    const next = rankByPriority(open, state.meta)[0];
    const detail = !tasks.length ? (section === 'canvas' ? 'Add your Canvas file to begin.' : 'Add your first item to begin.')
      : next ? `Next: ${escapeHtml(next.title)}` : 'All caught up.';
    return `<a class="section-card" href="#${section}">
      <span class="eyebrow">${NAMES[section]}</span>
      <strong>${open.length} open</strong>
      <small>${detail}</small>
      <span class="section-go" aria-hidden="true">Open →</span>
    </a>`;
  };
  return `<div class="panel-heading"><div><p class="eyebrow">Focus on one</p><h2>Sections</h2></div></div>${card('canvas')}${card('life')}`;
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
    stat('Completed', done.length, 'good') +
    stat('On time', rate.rate === null ? '–' : `${Math.round(rate.rate * 100)}%`) +
    stat('Day streak', days) +
    stat('Actual vs estimate', totals.estimate ? `${Math.round((totals.actual / totals.estimate) * 10) / 10}×` : '–');

  const weeks = weeklyCompletions(all, state.meta);
  $('#chartWeeks').innerHTML = weeks.some(week => week.count)
    ? `<ol class="columns" aria-label="Finished per week">${weeks.map(week => {
        const max = Math.max(1, ...weeks.map(item => item.count));
        const label = new Date(week.start).toLocaleDateString([], { month: 'short', day: 'numeric' });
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
    return `<button type="button" class="course-row" data-open-group="${escapeHtml(course)}" data-section="${scope}" aria-label="${escapeHtml(course)}: ${open} open, ${items.length} total. Show them all."><span style="--course:${courseColor(course)}"></span><div><strong>${escapeHtml(course)}</strong><small>${open} open · ${items.length} total</small></div><i class="row-go" aria-hidden="true">→</i></button>`;
  }).join('');
  return `<div class="panel-heading"><div><p class="eyebrow">Tap one to see everything in it</p><h2>${scope === 'canvas' ? 'Courses' : 'Lists'}</h2></div></div><div class="course-list">${rows}</div>`;
}

const rowWhen = task => task.deleted ? 'Removed' : isComplete(task) ? 'Done' : formatDue(task);
/** One task as a row: tick circle, name, pin, pencil, three dots and its date. Used by the list pages and the calendar. */
const taskRow = task => `
    <article class="assignment-row ${isComplete(task) || task.deleted ? 'done' : ''}">
      <button class="check-button" data-complete="${escapeHtml(task.uid)}" ${task.deleted ? 'disabled' : ''} aria-label="${isComplete(task) ? 'Reopen' : 'Complete'} ${escapeHtml(task.title)}">${isComplete(task) ? '✓' : ''}</button>
      <div class="assignment-main" data-edit="${escapeHtml(task.uid)}" role="button" tabindex="0">
        <div class="course-label"><i style="--course:${courseColor(task.course)}"></i>${escapeHtml(task.course)}</div>
        <strong>${escapeHtml(task.title)}</strong>
        <small>${isEvent(task) ? `Event · ${hours(eventMinutes(task))}` : `${effort(task)} min`}${clashNote(task) ? ` · <span class="late">${escapeHtml(clashNote(task))}</span>` : ''}${isComplete(task) && state.meta[task.uid]?.actual ? ` · took ${state.meta[task.uid].actual} min` : ''}${state.meta[task.uid]?.notes ? ' · Notes added' : ''}${repeatKind(task) ? ` · Repeats ${repeatWords(repeatKind(task))}` : ''}${task.canvasDue && !task.deleted ? ` · <span class="changed">Date changed · Canvas says ${shortDay(task.canvasDue)}</span>` : ''}</small>
      </div>
      <div class="row-tools">${task.deleted ? '' : pinHtml(task) + editHtml(task)}${moreHtml(task)}</div>
      <div class="assignment-due ${!task.deleted && isOverdue(task) ? 'late' : ''}">${rowWhen(task)}</div>
    </article>`;

function renderList(section) {
  const word = WORDS[section];
  const mine = state.tasks.filter(task => task.section === section);
  const list = $(`#${section}List`);
  if (!mine.length) {
    list.innerHTML = section === 'canvas'
      ? '<div class="empty-state"><strong>Nothing here yet.</strong><p>Add your Canvas file on the <a href="#canvas/calendars">Files</a> page.</p></div>'
      : '<div class="empty-state"><strong>Nothing here yet.</strong><p>Use “Add item” above to start your first list.</p></div>';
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
    ? '<p class="list-note">Ticked the wrong one? Tap its green tick to put it back on your list.</p>'
    : filter === 'open' && finishedCount && !query
      ? `<p class="list-note"><button type="button" class="link-button" data-show="completed" data-show-in="${section}">Show ${plural(finishedCount, `completed ${word}`)}</button></p>`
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
    ? `<details class="finished-group" data-finished="${section}" ${finishedOpen[section] ? 'open' : ''}><summary>Finished<span>${plural(group.tasks.length, word)}</span></summary><p class="list-note">Tap a green tick to put that ${word} back on your list.</p>${group.tasks.map(row).join('')}</details>`
    : heading(group) + group.tasks.map(row).join('')).join('');
  const body = !tasks.length ? `<div class="empty-state"><strong>No ${word}s found.</strong><p>Try a different filter or search.</p></div>`
    : filter === 'removed' || filter === 'completed' ? tasks.map(row).join('') : grouped();
  list.innerHTML = (filter === 'completed' ? hint : '') + body + (filter === 'open' ? hint : '');
}
const listGroup = { canvas: '', life: '' };
const finishedOpen = { canvas: false, life: false };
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
  if (!parsed.length) { toast('No dated entries were found in that file. Choose the .ics file downloaded from Canvas. The steps are under Canvas, Files, “Show me the steps”.', '', 11000); return; }
  const result = mergeImport(state.tasks, parsed);
  state.tasks = result.tasks;
  saveState();
  render();
  const parts = [];
  if (result.added) parts.push(`Added ${plural(result.added, 'assignment')}.`);
  if (result.updated) parts.push(`Updated ${result.updated}.`);
  if (!result.added && !result.updated) parts.push('Already up to date.');
  if (result.stillRemoved) parts.push(`${result.stillRemoved} stay removed; restore them on the Files page.`);
  if (result.moved.length) {
    const first = result.moved[0];
    parts.push(`${result.moved.length === 1 ? 'A date you changed has moved in Canvas' : `${result.moved.length} dates you changed have moved in Canvas`}: ${first.title} is now due ${longWhen(first.due)}${result.moved.length > 1 ? ', and more' : ''}.`);
  }
  toast(parts.join(' '), '', result.moved.length ? 12000 : 0);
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
// `undoUid` adds an Undo button that reopens that assignment, for a tick on the wrong row.
function toast(text, undoUid = '', stay = 0) {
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
  toastTimer = setTimeout(() => el.classList.remove('show'), stay || (undoUid ? 7000 : 3200));
}

let renderTimer;
function toggleComplete(uid, source) {
  const done = !metaComplete(state.meta, uid);
  const weekBefore = weekProgress(activeTasks(), state.meta);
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
    if (spot) burst(spot.left + spot.width / 2, spot.top + spot.height / 2, left ? 18 : 28, undefined, left ? 1.25 : 1.6);
    if (week.total && weekBefore.total) popCompass(weekBefore.done / weekBefore.total, week.done / week.total);
    if (!left && !calm()) {
      setTimeout(() => burst(innerWidth * 0.3, innerHeight * 0.35, 22), 160);
      setTimeout(() => burst(innerWidth * 0.7, innerHeight * 0.3, 22), 320);
    }
    if (!calm()) navigator.vibrate?.(left ? [18, 40, 10] : [24, 60, 24, 60, 50]);
    toast(again ? `${CHEERS[Math.floor(Math.random() * CHEERS.length)]} It comes round again ${longDay(again.due)}.` : left ? `${CHEERS[Math.floor(Math.random() * CHEERS.length)]} ${left} to go this week.` : 'Everything due this week is done. Enjoy the quiet.', uid);
    // On the week's last tick the question waits, so it does not sit over the compass being mended.
    if (prefs.askTime && !isEvent(state.tasks.find(task => task.uid === uid))) {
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
/** Pins or unpins an item, then puts the keyboard back on the same pin. */
function togglePin(uid) {
  const on = !isPinned(state.meta, uid);
  updateMeta(state.meta, uid, { pinned: on });
  saveState();
  render();
  document.querySelector(`[data-view]:not([hidden]) [data-sub]:not([hidden]) [data-pin="${CSS.escape(uid)}"], [data-view="overview"]:not([hidden]) [data-pin="${CSS.escape(uid)}"]`)?.focus();
  toast(on ? 'Pinned. Switch on “My picks only” on a plan to see just your picks.' : 'Unpinned.');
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
  toast('Recorded. Your plans will get more accurate.');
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
function openItemDialog(uid = '', focus = '', preset = {}) {
  const task = uid ? state.tasks.find(t => t.uid === uid) : null;
  if (uid && !task) return;
  closeMenu();
  const canvas = task?.section === 'canvas';
  const entry = task ? state.meta[task.uid] : null;
  const when = task && hasDate(task) ? whenFields(task.due, !canvas) : { date: preset.date || '', time: '' };
  $('#itemUid').value = task ? task.uid : '';
  $('#itemEyebrow').textContent = canvas ? task.course : 'Life Compass';
  $('#itemTitle').textContent = canvas ? task.title : task ? 'Change this item' : 'Add an item';
  $('#itemLifeFields').hidden = canvas;
  $('#itemName').value = task ? task.title : '';
  $('#itemList').value = task && !canvas ? task.course : preset.list || '';
  $('#itemEventWrap').hidden = canvas;
  $('#itemEvent').checked = isEvent(task);
  $('#itemEnd').value = isEvent(task) ? whenFields(task.ends, false).time : '';
  $('#itemRepeatWrap').hidden = canvas;
  $('#itemRepeat').value = task ? repeatKind(task) : '';
  $('#itemDateLabel').textContent = canvas ? 'Due date' : 'Date (optional)';
  $('#itemTimeLabel').textContent = canvas ? 'Time' : 'Time (optional)';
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
  setMinutes('Took', done ? entry?.actual ?? null : null);
  $('#itemNotes').value = entry?.notes || '';
  $('#itemRemove').hidden = !task;
  $('#itemRemove').textContent = task?.deleted ? 'Restore to list' : 'Remove from list';
  $('#itemError').textContent = '';
  $('#itemDialog').showModal();
  if (focus) $(`#item${focus}`).focus();
  else if (!canvas) $('#itemName').focus();
}
/** Shows the boxes that fit: an event has an end time and no estimate of its own. */
function eventFields() {
  const event = !$('#itemEventWrap').hidden && $('#itemEvent').checked;
  const canvas = $('#itemEventWrap').hidden;
  $('#itemEndWrap').hidden = !event;
  $('#itemEffortWrap').hidden = event;
  $('#itemTookWrap').hidden = event || !$('#itemTookWrap').dataset.done;
  $('#itemDateLabel').textContent = canvas ? 'Due date' : event ? 'Date' : 'Date (optional)';
  $('#itemTimeLabel').textContent = canvas ? 'Time' : event ? 'Starts at' : 'Time (optional)';
  clearClash();
}
// A clash warning is shown once; saving again without changing the time goes ahead.
let clashOk = '';
function clearClash() {
  clashOk = '';
  $('#itemClash').hidden = true;
  $('#itemSave').textContent = 'Save';
}
function clashText(clashes) {
  const first = clashes[0];
  return `${first.task.title} (${longDay(first.start)}, ${rangeText(first.start, first.end)})${clashes.length > 1 ? ` and ${clashes.length - 1} more` : ''}`;
}
function saveItem() {
  const fail = text => { $('#itemError').textContent = text; };
  let uid = $('#itemUid').value;
  const task = uid ? state.tasks.find(t => t.uid === uid) : null;
  const canvas = task?.section === 'canvas';
  const date = $('#itemDate').value, time = $('#itemTime').value;
  if (time && !date) return fail('Choose a date as well, or clear the time.');
  if (canvas && !date) return fail('An assignment needs a due date.');
  const event = !canvas && $('#itemEvent').checked, endTime = $('#itemEnd').value;
  if (event && (!date || !time)) return fail('An event needs a date and a start time.');
  if (event && !endTime) return fail('Choose when it ends.');
  const starts = date ? new Date(`${date}T${time || '23:59'}`) : null;
  let ends = null;
  if (event) {
    // An end at or before the start is the next day: a night shift.
    ends = new Date(`${date}T${endTime}`);
    if (ends <= starts) ends.setDate(ends.getDate() + 1);
  }
  const minutes = event ? Math.min(1440, Math.round((ends - starts) / 60000)) : readMinutes('Effort', 1440);
  if (!minutes) return fail('Enter how long it will take in minutes, up to 24 hours (1440).');
  if (event) {
    const repeat = $('#itemRepeat').value, key = `${date}T${time}-${endTime}-${repeat}`;
    const clashes = findClashes(state.tasks.filter(other => shown(other.section)), state.meta, { uid: uid || 'new', section: 'life', due: starts.toISOString(), ends: ends.toISOString(), repeat }, { ahead: true });
    if (clashes.length && clashOk !== key) {
      clashOk = key;
      $('#itemClash').textContent = `This overlaps ${clashText(clashes)}. Change the time, or choose Save anyway.`;
      $('#itemClash').hidden = false;
      $('#itemSave').textContent = 'Save anyway';
      $('#itemError').textContent = '';
      return;
    }
  }
  const done = Boolean(task) && !task.deleted && isComplete(task);
  const took = done ? readMinutes('Took', 6000) : null;
  if (Number.isNaN(took)) return fail('Enter how long it took in minutes, or choose Not recorded.');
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
      const fields = { title: $('#itemName').value, list: $('#itemList').value, due, repeat: $('#itemRepeat').value, ends };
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
  if (Object.keys(changes).length) updateMeta(state.meta, uid, changes);
  saveState();
  $('#itemDialog').close();
  render();
  toast(!task ? 'Added to Life Compass.' : changes.actual ? 'Saved. Future plans will learn from that time.' : 'Saved.');
}
function toggleRemoved(uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  const removing = !task.deleted;
  setDeleted(state.tasks, uid, removing);
  saveState();
  render();
  toast(removing ? 'Removed. To bring it back, set the filter on the list page to Removed.' : 'Back on your list.');
}

// --- Quick add: one typed line becomes a Life item ---------------------------------------
const quickRead = () => parseQuickAdd($('#quickInput').value, new Date(), listLists(state.tasks, state.meta).map(list => list.name));
// On the Items page with one list showing, new things go into that list unless the line says otherwise.
const quickList = read => read.list || (currentRoute().page === 'items' ? listGroup.life : '');
function quickParts(read) {
  const due = read.due;
  return [
    due ? due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(due.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }) : 'no date',
    read.ends ? rangeText(due, read.ends) : due && read.hasTime ? due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '',
    repeatWords(read.repeat),
    quickList(read) ? `in ${quickList(read)}` : '',
    read.minutes && !read.ends ? `${read.minutes} min` : ''
  ].filter(Boolean);
}
const quickClashes = read => (read.ends ? findClashes(state.tasks.filter(other => shown(other.section)), state.meta, { uid: 'new', section: 'life', due: read.due.toISOString(), ends: read.ends.toISOString(), repeat: read.repeat }, { ahead: true }) : []);
function quickPreview() {
  const el = $('#quickPreview');
  el.classList.remove('error');
  if (!$('#quickInput').value.trim()) { el.textContent = 'After the name you can add a day, a time, “every week”, #List or 30m. This line shows what was understood.'; return; }
  const read = quickRead();
  el.innerHTML = read.title
    ? `<strong>${escapeHtml(read.title)}</strong>${quickParts(read).map(part => ` · ${escapeHtml(part)}`).join('')}${quickClashes(read).length ? `<br><span class="late">Overlaps ${escapeHtml(clashText(quickClashes(read)))}. You can still add it.</span>` : ''}`
    : 'Give it a name as well.';
}
function quickAdd() {
  const read = quickRead(), el = $('#quickPreview');
  const fail = text => { el.textContent = text; el.classList.add('error'); $('#quickInput').focus(); };
  if (!read.title) return fail('Give it a name first.');
  const uid = `life-${crypto.randomUUID()}`;
  try { state.tasks = addItem(state.tasks, { title: read.title, list: quickList(read), due: read.due, repeat: read.repeat, ends: read.ends }, uid).tasks; }
  catch (error) { return fail(error.message); }
  updateMeta(state.meta, uid, { effort: read.ends ? Math.min(1440, Math.round((read.ends - read.due) / 60000)) : read.minutes ?? 30 });
  const summary = quickParts(read).join(' · ');
  saveState();
  $('#quickInput').value = '';
  quickPreview();
  render();
  toast(`Added: ${read.title} · ${summary}.`);
  $('#quickInput').focus();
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
  if (!count && !notes.length) notes.push(found.kind === 'calendar' ? 'No dated entries were found. Make sure it is a calendar (.ics) file.' : 'No items were found.');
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
  }).join('') : '<p class="view-copy">No lists yet. Add an item and give it a list.</p>';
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
    toast(`Removed ${plural(removed, 'item')}. To bring one back, set the filter on the Items page to Removed.`);
    return;
  } else return;
  renderLists();
  $('#listsBody').querySelector('.editing input, .editing select, .editing button')?.focus();
}

// --- The three-dots menu ----------------------------------------------------------------
let menuFor = null; // the button whose menu is open
function menuItems(task) {
  const item = (act, label, cls = '') => `<button type="button" role="menuitem" data-act="${act}" class="${cls}">${label}</button>`;
  if (task.deleted) return item('remove', 'Restore to list');
  const done = isComplete(task), url = safeUrl(task.url), life = task.section === 'life';
  return [
    item('edit', 'Edit'),
    url ? `<a role="menuitem" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open in Canvas</a>` : '',
    item('complete', done ? 'Put back on my list' : 'Mark complete'),
    done ? item('took', 'Record how long it took') : '',
    task.canvasDue ? item('canvasdate', 'Use the Canvas date') : '',
    life ? item('move', 'Move to another list') : '',
    life ? item('duplicate', 'Duplicate') : '',
    item('remove', 'Remove from list', 'danger')
  ].join('');
}
function openMenu(button) {
  const task = state.tasks.find(t => t.uid === button.dataset.menu);
  const again = menuFor === button;
  closeMenu();
  if (!task || again) return;
  const menu = $('#rowMenu');
  menu.dataset.uid = task.uid;
  menu.setAttribute('aria-label', `Options for ${task.title}`);
  menu.innerHTML = menuItems(task);
  menu.hidden = false;
  // Under the button, lined up with its right edge; above it when there is no room below.
  const spot = button.getBoundingClientRect(), box = menu.getBoundingClientRect();
  const below = spot.bottom + 6;
  menu.style.top = `${below + box.height > innerHeight - 8 ? Math.max(8, spot.top - box.height - 6) : below}px`;
  menu.style.left = `${Math.max(8, Math.min(spot.right - box.width, innerWidth - box.width - 8))}px`;
  menuFor = button;
  button.setAttribute('aria-expanded', 'true');
  menu.querySelector('[role="menuitem"]').focus({ preventScroll: true });
}
function closeMenu(refocus = false) {
  if (!menuFor) return;
  $('#rowMenu').hidden = true;
  menuFor.setAttribute('aria-expanded', 'false');
  if (refocus && menuFor.isConnected) menuFor.focus();
  menuFor = null;
}
function menuAction(act, uid) {
  const task = state.tasks.find(t => t.uid === uid);
  if (!task) return;
  if (act === 'edit') openItemDialog(uid);
  else if (act === 'move') openItemDialog(uid, 'List');
  else if (act === 'complete') toggleComplete(uid);
  else if (act === 'took') askTime(uid);
  else if (act === 'remove') toggleRemoved(uid);
  else if (act === 'canvasdate') {
    const official = task.canvasDue;
    state.tasks = changeDue(state.tasks, uid, official);
    saveState();
    render();
    toast(`Back to the Canvas date: ${longWhen(official)}.`);
  } else if (act === 'duplicate') {
    const copy = `life-${crypto.randomUUID()}`;
    state.tasks = addItem(state.tasks, { title: `${task.title.slice(0, 190)} (copy)`, list: task.course, due: hasDate(task) ? new Date(task.due) : null, repeat: repeatKind(task), ends: task.ends || null }, copy).tasks;
    updateMeta(state.meta, copy, { effort: effort(task), notes: state.meta[uid]?.notes || '' });
    saveState();
    render();
    toast('Copy added.');
  }
}

// --- Guided tour ------------------------------------------------------------------
// Each step names the page it describes; the app turns to that page behind the tour.
// `help` says which page's "How this page works" link replays the step.
const TOUR = [
  { at: 'overview', help: [], title: 'Welcome to Calendar Compass', text: 'One place for what you need to do and when. It works on this device straight away, with no account, and keeps working offline. This tour walks through each tab. Skip it whenever you like: you can replay it from Settings, and every tab has a “How this page works” link.' },
  { at: 'overview', help: ['overview'], title: 'Overview: the weekly compass', text: 'Every Monday the compass starts in pieces. Each thing you tick off that is due this week puts a piece back, and when everything is done the compass is whole. The count beside it always says exactly where you stand. Anything left over from last week carries in.' },
  { at: 'overview', help: ['overview'], title: 'Overview: what to do next', text: '“Your next move” is the most pressing thing across everything you have on. Under it, your week is laid out day by day, fitted to the time you say you have. If the week will not fit, a warning names what is at risk.' },
  { at: 'overview', help: ['overview'], title: 'Overview: focus on part of it', text: 'The buttons under the compass narrow the plan: show only one section, or switch on “My picks only”. To pick something, tap the pin beside it. Narrowing changes what the plan shows, never the compass. That still needs everything due this week.' },
  { at: 'canvas/calendars', needs: 'canvas', help: ['canvas'], title: 'Canvas: bring in your schoolwork', text: 'In Canvas, open Calendar, choose Calendar Feed, and download the .ics file. Then choose that file here, under Canvas, Files. Add it again whenever new work is posted; nothing is duplicated. Added the wrong file? Remove it on this same page.' },
  { at: 'canvas', needs: 'canvas', help: ['canvas'], title: 'Canvas: plan by class', text: 'The Plan page works like the Overview, for schoolwork only. The buttons under the compass are your classes: tap one or more to plan just those. Under Courses, tap a class to open everything it has set.' },
  { at: 'canvas/assignments', needs: 'canvas', help: ['canvas'], title: 'Canvas: every assignment', text: 'Assignments sit under headings: Overdue, Due this week, then each week after. Tick the circle when something is done. The pencil beside an assignment changes its date, how long it will take, how long it took, and its notes. The three dots hold everything else, such as removing it. The class chooser and the search box narrow the list.' },
  { at: 'life', needs: 'life', help: ['life'], title: 'Life: add anything', text: 'Type it into Quick add in plain words, such as “pay rent friday 5pm every month #Bills”. The line underneath shows what was understood before you add it. Prefer a form? Choose “Add item”. Life Compass has its own compass and plan, and the buttons under the compass are your lists.' },
  { at: 'life', needs: 'life', help: ['life'], title: 'Life: events at a set time', text: 'Some things happen at a set time: an appointment, a class, a shift. Give one a time range, such as “dentist tuesday 3pm-4pm”, or tick “It happens at a set time” in the form. An event stays on its day, uses up that day’s time in your plan, and the app warns you when two overlap.' },
  { at: 'life/import', needs: 'life', help: ['life'], title: 'Life: bring things in', text: 'Already keep a calendar somewhere else? The Import page reads a calendar file from Apple, Google or Outlook, or a list you paste, and shows what it found before adding anything. It is a one-time copy, read on this device. Each thing you bring in is listed there, so you can remove it again.' },
  { at: 'life/items', needs: 'life', help: ['life'], title: 'Life: your items', text: 'Everything you have added, under the same week headings. Items without a date wait here under “No date” and are not put into the weekly plan. The pencil beside an item changes its name, list, date and how long it will take. The three dots can move, duplicate or remove it. Something that repeats comes back on its next date when you tick it off. “Manage lists” renames, merges or deletes a list.' },
  { at: 'overview/calendar', help: ['overview', 'canvas', 'life'], title: 'The calendar', text: 'Overview, Canvas and Life each have a Calendar page: the month at a glance, with what is on each day. Tap a day to see its list underneath, and tick things off, pin them, edit them or open the three dots right there. Finished things stay on their day, crossed out. Something that repeats is shown faintly on the dates it will come round again.' },
  { at: 'overview', help: ['overview', 'canvas', 'life'], title: 'Ticked the wrong thing?', text: 'Choose Undo on the message that appears. If the message has gone, every plan has a “Finished this week” list with a Put back button. Older finished work is on the Assignments or Items page, under Finished: tap its green tick.' },
  { at: 'insights', help: ['insights'], title: 'Insights: how it is going', text: 'See what you finished each week, how often you were on time, and where your hours go. When you tick something off, the app asks how long it took. You can also set or correct that later with the pencil. Either way, future plans adjust to how long things really take you.' },
  { at: 'settings', help: ['settings'], title: 'Settings: sync and account', text: 'Choose “Sync devices” to make a free account and see the same lists on your phone and computer. Your password, two-step sign-in and signing out are all in there. Without an account, everything simply stays on this device.' },
  { at: 'settings', help: ['settings'], title: 'Settings: make it yours', text: 'Choose light or dark, how much time you have on a normal day, and which screen opens first. Not a student? Switch Canvas Compass off. You can also add deadline alerts to your phone’s calendar, replay this tour, and send feedback. Keep a calendar somewhere else already? Choose “Bring in a calendar” for the steps.' }
];
let tour = [], introAt = 0, tourReturn = null, tourWhole = false;
/** Starts the whole tour, or only the steps for one page ('overview', 'canvas', …). */
function startTour(page = '') {
  tour = TOUR.filter(step => (!step.needs || shown(step.needs)) && (!page || step.help.includes(page)));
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
  else setTimeout(() => { $('#pasteInput').scrollIntoView({ block: 'center' }); $('#pasteInput').focus(); }, 60);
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
      : error?.status ? 'That could not be sent. Please try again in a moment.'
      : 'You appear to be offline. Your message is still here; try again when you are connected.';
    return;
  }
  $('#feedbackForm').reset();
  $('#feedbackDialog').close();
  toast('Thank you. Your feedback was sent.');
}

// --- Wiring -----------------------------------------------------------------------
applyTheme();
applyEffects();
{
  const chart = document.createElement('div');
  chart.className = 'chart-bg';
  chart.setAttribute('aria-hidden', 'true');
  // Specks of brass dust rising slowly, each on its own path.
  const motes = Array.from({ length: 18 }, (_, index) => `<i class="mote" style="left:${(index * 53 + 7) % 100}%;--size:${2 + (index % 4)}px;--time:${14 + (index * 7) % 15}s;--wait:${-((index * 5) % 23)}s;--sway:${(index % 2 ? 1 : -1) * (18 + (index * 11) % 40)}px"></i>`).join('');
  chart.innerHTML = chartBackdrop() + motes;
  document.body.prepend(chart);
  // The chart slips behind the page a little as it scrolls.
  let ticking = false;
  addEventListener('scroll', () => {
    if (ticking || calm()) return;
    ticking = true;
    requestAnimationFrame(() => { chart.style.setProperty('--sy', String(Math.round(scrollY))); ticking = false; });
  }, { passive: true });
}
const now = new Date();
$('#todayLabel').textContent = now.toLocaleDateString([], { weekday: 'long' });
$('#todayDate').textContent = now.toLocaleDateString([], { month: 'short', day: 'numeric' });
$('#defaultTime').value = String(prefs.minutes);
$('#themeSelect').value = prefs.theme;
$('#effectsToggle').checked = prefs.effects;
$('#askTimeToggle').checked = prefs.askTime;
$('#leadSelect').value = prefs.lead;
$('#openOnSelect').value = prefs.openOn;
$('#showCanvasToggle').checked = prefs.showCanvas;
$('#showLifeToggle').checked = prefs.showLife;

$('#fileInput').addEventListener('change', e => {
  if (e.target.files[0]) importFile(e.target.files[0]);
  e.target.value = ''; // allow choosing the same file name again
});
$('#defaultTime').addEventListener('change', e => {
  prefs.minutes = planMinutes = Number(e.target.value); savePrefs(); render();
});
$('#themeSelect').addEventListener('change', e => { prefs.theme = e.target.value; savePrefs(); applyTheme(); });
$('#effectsToggle').addEventListener('change', e => { prefs.effects = e.target.checked; savePrefs(); applyEffects(); });
$('#askTimeToggle').addEventListener('change', e => { prefs.askTime = e.target.checked; savePrefs(); });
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
document.addEventListener('change', e => {
  const select = e.target.closest('.time-select');
  if (!select) return;
  // For this sitting only; the usual amount is set in Settings.
  planMinutes = Number(select.value);
  const root = select.closest('.plan-root');
  render();
  root.querySelector('.time-select')?.focus();
});
document.addEventListener('click', e => {
  const more = e.target.closest('[data-menu]');
  if (more) { openMenu(more); return; }
  const act = e.target.closest('#rowMenu [data-act]');
  if (act) { const uid = $('#rowMenu').dataset.uid; closeMenu(); menuAction(act.dataset.act, uid); return; }
  closeMenu();
  const other = e.target.closest('[data-took-other]');
  if (other) { hideTimeCard(); openItemDialog(other.dataset.tookOther, 'Took'); return; }
  const complete = e.target.closest('[data-complete], .complete-action');
  if (complete) toggleComplete(complete.dataset.complete || complete.dataset.uid, complete);
  const edit = e.target.closest('[data-edit]'); if (edit) openItemDialog(edit.dataset.edit);
  const undo = e.target.closest('[data-undo]'); if (undo) { if (metaComplete(state.meta, undo.dataset.undo)) toggleComplete(undo.dataset.undo); return; }
  const show = e.target.closest('[data-show]');
  if (show) { const filter = $(`#${show.dataset.showIn}Filter`); filter.value = show.dataset.show; renderList(show.dataset.showIn); filter.focus(); return; }
  const took = e.target.closest('[data-took]'); if (took) recordTime(took.dataset.tookUid, Number(took.dataset.took));
  const calendar = e.target.closest('[data-calendar]'); if (calendar) toggleCalendar(calendars[Number(calendar.dataset.calendar)]);
  if (e.target.closest('[data-add-item]')) openItemDialog();
  const starter = e.target.closest('[data-starter]');
  if (starter) { openItemDialog('', '', { list: starter.dataset.starter }); return; }
  const pin = e.target.closest('[data-pin]');
  if (pin) { togglePin(pin.dataset.pin); return; }
  const back = e.target.closest('[data-putback]');
  if (back) { if (metaComplete(state.meta, back.dataset.putback)) toggleComplete(back.dataset.putback); return; }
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
// Remember whether "Finished" is open on a list page, so it stays that way after a tick.
document.addEventListener('toggle', e => {
  const section = e.target.dataset?.finished;
  if (section) finishedOpen[section] = e.target.open;
}, true);
document.addEventListener('keydown', e => {
  if (menuFor) {
    const items = [...$('#rowMenu').querySelectorAll('[role="menuitem"]')], at = items.indexOf(document.activeElement);
    const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); items[to].focus({ preventScroll: true }); return; }
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); return; }
    if (e.key === 'Tab') closeMenu();
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const edit = e.target.closest?.('.assignment-main[data-edit]');
  if (edit) { e.preventDefault(); openItemDialog(edit.dataset.edit); }
});
// The menu is pinned to where its button was, so it goes away when the page moves.
addEventListener('scroll', () => closeMenu(), true);
addEventListener('resize', () => closeMenu());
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
$('#itemEvent').addEventListener('change', () => { eventFields(); if ($('#itemEvent').checked) $('#itemTime').focus(); });
for (const id of ['itemDate', 'itemTime', 'itemEnd', 'itemRepeat']) $(`#${id}`).addEventListener('input', clearClash);
$('#quickInput').addEventListener('input', quickPreview);
$('#quickForm').addEventListener('submit', e => { e.preventDefault(); quickAdd(); });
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
window.addEventListener('hashchange', render);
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
quickPreview();
render();
const sync = initSync({ state, persist, render });
if ($('#syncButton').hidden) {
  $('#openSync').hidden = true;
  $('#syncSummary').textContent = 'Sync is not set up in this copy of Calendar Compass. Everything stays on this device.';
}
if (!prefs.introSeen) startTour();
