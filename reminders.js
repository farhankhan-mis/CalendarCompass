// Deadline reminders without a server: writes a small calendar file of open deadlines,
// each with an alert, for the phone's own calendar app to deliver. Pure, so it is tested in Node.

export const LEADS = {
  evening: 'The evening before (6 PM)',
  day: '24 hours before',
  hours: '2 hours before'
};

const BACKSLASH = String.fromCharCode(92);
// Calendar text escapes backslash, semicolon, comma and line breaks.
function escapeText(value) {
  let out = '';
  for (const char of String(value)) {
    if (char === BACKSLASH || char === ';' || char === ',') out += BACKSLASH + char;
    else if (char === '\n') out += BACKSLASH + 'n';
    else if (char !== '\r') out += char;
  }
  return out;
}
const stamp = date => date.toISOString().split('-').join('').split(':').join('').slice(0, 15) + 'Z';
// Lines longer than 75 characters are continued on the next line with a leading space.
function fold(line) {
  const parts = [];
  let rest = line;
  while (rest.length > 73) { parts.push(rest.slice(0, 73)); rest = ' ' + rest.slice(73); }
  parts.push(rest);
  return parts.join('\r\n');
}

/** Minutes before the deadline at which the alert should fire. */
export function leadMinutes(due, lead) {
  if (lead === 'hours') return 120;
  if (lead === 'day') return 1440;
  const alert = new Date(due);
  alert.setDate(alert.getDate() - 1);
  alert.setHours(18, 0, 0, 0);
  return Math.max(60, Math.round((new Date(due) - alert) / 60000));
}

/**
 * Builds the calendar file text for every task given. Event ids are stable, so adding
 * the file again updates the same events in most calendar apps without duplicating them.
 */
export function buildReminderCalendar(tasks, { lead = 'evening', now = new Date() } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calendar Compass//Deadline reminders//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Calendar Compass deadlines'];
  for (const task of tasks) {
    const due = new Date(task.due);
    if (Number.isNaN(due.getTime())) continue;
    // An event keeps its own start and end; a deadline becomes a half-hour block ending when it is due.
    const ends = task.ends ? new Date(task.ends) : null;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeText(task.uid)}@canvas-compass`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(ends ? due : new Date(due.getTime() - 30 * 60000))}`,
      `DTEND:${stamp(ends || due)}`,
      `SUMMARY:${escapeText(`${ends ? '' : 'Due: '}${task.title} (${task.course})`)}`
    );
    if (task.url) lines.push(`URL:${task.url}`);
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(`${task.title} ${ends ? 'is coming up' : 'is due soon'}`)}`,
      // Alerts count back from the event's start, which is 30 minutes before the deadline.
      `TRIGGER:-PT${ends ? leadMinutes(due, lead) : Math.max(15, leadMinutes(due, lead) - 30)}M`,
      'END:VALARM',
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
