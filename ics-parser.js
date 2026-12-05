// One pass, so an escaped backslash followed by "n" is not mistaken for a newline.
const unescapeText = (value = '') => value
  .replace(/\\([\\;,nN])/g, (_, char) => (char === 'n' || char === 'N' ? '\n' : char));

export function unfoldIcs(text) {
  return text.replace(/\r?\n[ \t]/g, '');
}

function parseDate(raw) {
  if (!raw) return null;
  const value = raw.trim();
  if (/^\d{8}$/.test(value)) {
    const y = +value.slice(0, 4), m = +value.slice(4, 6) - 1, d = +value.slice(6, 8);
    return new Date(y, m, d, 23, 59, 59);
  }
  const match = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!match) return new Date(value);
  const [, y, mo, d, h, mi, s, z] = match;
  if (z === 'Z') return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
  // Floating Canvas dates are interpreted in the student's local timezone.
  return new Date(+y, +mo - 1, +d, +h, +mi, +s);
}

function valueFor(lines, key) {
  const line = lines.find(item => item.startsWith(`${key}:`) || item.startsWith(`${key};`));
  if (!line) return '';
  return line.slice(line.indexOf(':') + 1);
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

// Canvas writes "Title [COURSE]"; some other calendars write "[COURSE] Title".
const TRAILING_COURSE = /\s*\[([^\]]+)]\s*$/;
const LEADING_COURSE = /^\s*\[([^\]]+)]\s*/;

function splitSummary(summary) {
  for (const pattern of [TRAILING_COURSE, LEADING_COURSE]) {
    const match = summary.match(pattern);
    const title = match && summary.replace(pattern, '').trim();
    if (title) return { title, course: match[1].trim() };
  }
  return { title: summary, course: '' };
}

function fallbackCourse(description, categories) {
  const courseLine = description.match(/(?:^|\n)(?:Course|Calendar):\s*([^\n]+)/i);
  if (courseLine) return courseLine[1].trim();
  if (categories) return categories.split(',')[0].trim();
  return 'Canvas';
}

export function parseIcs(text) {
  const unfolded = unfoldIcs(text);
  const blocks = unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || [];
  return blocks.map((block, index) => {
    // Reminders nested in an event carry their own DESCRIPTION; ignore them.
    const lines = block.replace(/BEGIN:VALARM[\s\S]*?END:VALARM/g, '').split(/\r?\n/);
    const summary = unescapeText(valueFor(lines, 'SUMMARY')).trim() || 'Untitled assignment';
    const description = unescapeText(valueFor(lines, 'DESCRIPTION')).trim();
    const categories = unescapeText(valueFor(lines, 'CATEGORIES')).trim();
    const due = parseDate(valueFor(lines, 'DTSTART'));
    const { title, course } = splitSummary(summary);
    return {
      uid: unescapeText(valueFor(lines, 'UID')).trim() || `${summary}-${due?.toISOString() || index}`,
      title,
      course: course || fallbackCourse(description, categories),
      description,
      url: httpUrl(unescapeText(valueFor(lines, 'URL')).trim()),
      due: due && !Number.isNaN(due.valueOf()) ? due.toISOString() : null
    };
  }).filter(event => event.due);
}
