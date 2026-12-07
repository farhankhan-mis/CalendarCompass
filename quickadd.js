// Quick add: turns one typed line into a Life item, on the device, with no service involved.
//   "pay rent friday 5pm every month #Bills 30m"
// Anything it does not recognise stays in the name, and the app shows what it understood
// before anything is saved. Pure logic: no DOM, so it runs in the Node tests.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_WORD = 'sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?';
const FULL_DAY = DAYS.join('|');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORD = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const LEAD = '(?:(?:on|by|due|at|for|this|from|starting)\\s+)*';
const dayIndex = word => DAYS.findIndex(day => day.startsWith(word.toLowerCase().slice(0, 3)));
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date, count) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);

/**
 * Reads a line. Returns { title, list, due, ends, hasTime, repeat, minutes }:
 * `due` is a Date or null, `ends` is a Date when a time range was given (an event), `list` and `repeat` are '' when not given, `minutes` is null
 * when no length was given. `lists` are the names already in use, so "#bills" finds "Bills".
 */
export function parseQuickAdd(text, now = new Date(), lists = []) {
  let rest = ` ${String(text || '').replace(/\s+/g, ' ').trim()} `;
  const today = startOfDay(now);
  const out = { title: '', list: '', due: null, ends: null, hasTime: false, repeat: '', minutes: null };
  let date = null, time = null, endTime = null;
  // Takes the first match out of the line and hands it to `use`. Returning false leaves it in.
  const take = (pattern, use) => {
    const match = new RegExp(`\\s${pattern}(?=[\\s,.!])`, 'iu').exec(rest);
    if (!match || use(match) === false) return false;
    rest = `${rest.slice(0, match.index)} ${rest.slice(match.index + match[0].length)}`;
    return true;
  };
  const coming = weekday => addDays(today, (weekday - today.getDay() + 7) % 7);

  // The list: #Bills, or #car_stuff for two words.
  take('#([\\p{L}\\p{N}_-]{1,60})', match => {
    const typed = match[1].replace(/_/g, ' ');
    out.list = lists.find(name => name.toLowerCase() === typed.toLowerCase()) || typed[0].toUpperCase() + typed.slice(1);
  });

  // How often. "every friday" also sets the day.
  take(`every\\s+(${DAY_WORD})`, match => { out.repeat = 'weekly'; date = coming(dayIndex(match[1])); });
  if (!out.repeat) {
    take('(?:every\\s+(day|week|other\\s+week|2\\s+weeks|two\\s+weeks|month|year)|(daily|weekly|biweekly|fortnightly|monthly|yearly|annually))', match => {
      const word = (match[1] || match[2]).toLowerCase().replace(/\s+/g, ' ');
      out.repeat = { day: 'daily', daily: 'daily', week: 'weekly', weekly: 'weekly', month: 'monthly', monthly: 'monthly', year: 'yearly', yearly: 'yearly', annually: 'yearly' }[word] || 'biweekly';
    });
  }

  // How long it will take: 30m, 45 min, 2h, 1.5 hours.
  take('(?:for\\s+)?(\\d+(?:\\.\\d+)?)\\s*(m|mins?|minutes?|h|hrs?|hours?)', match => {
    const minutes = Math.round(Number(match[1]) * (match[2][0].toLowerCase() === 'h' ? 60 : 1));
    if (minutes < 1 || minutes > 1440) return false;
    out.minutes = minutes;
  });

  // A time range makes it an event: 3pm-4pm, 3-4:30pm, 9am to 5pm, 14:00-15:30.
  const MERIDIEM = '(am|pm|a\\.m\\.|p\\.m\\.)';
  const BETWEEN = '\\s*(?:-|–|—|to|until|till)\\s*';
  take(`${LEAD}(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}?${BETWEEN}(\\d{1,2})(?::(\\d{2}))?\\s*${MERIDIEM}`, match => {
    const [, h1, m1 = '0', half1, h2, m2 = '0', half2] = match;
    if (h1 < 1 || h1 > 12 || h2 < 1 || h2 > 12 || m1 > 59 || m2 > 59) return false;
    const clock = (hour, half) => (Number(hour) % 12) + (half[0].toLowerCase() === 'p' ? 12 : 0);
    endTime = [clock(h2, half2), Number(m2)];
    // "11-1pm" starts in the morning: with no am or pm of its own, the start takes the end's
    // unless that would put it after the end.
    let start = clock(h1, half1 || half2);
    if (!half1 && start * 60 + Number(m1) >= endTime[0] * 60 + endTime[1]) start = (start + 12) % 24;
    time = [start, Number(m1)];
  }) || take(`${LEAD}(\\d{1,2}):(\\d{2})${BETWEEN}(\\d{1,2}):(\\d{2})`, match => {
    const [, h1, m1, h2, m2] = match.map(Number);
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return false;
    time = [h1, m1]; endTime = [h2, m2];
  });

  // The time: 5pm, 5:30 pm, 17:00, noon, midnight.
  time || take(`${LEAD}(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)`, match => {
    const hour = Number(match[1]), minute = Number(match[2] || 0);
    if (hour < 1 || hour > 12 || minute > 59) return false;
    time = [(hour % 12) + (match[3][0].toLowerCase() === 'p' ? 12 : 0), minute];
  }) || take(`${LEAD}(\\d{1,2}):(\\d{2})`, match => {
    if (Number(match[1]) > 23 || Number(match[2]) > 59) return false;
    time = [Number(match[1]), Number(match[2])];
  }) || take(`${LEAD}(noon|midday|midnight)`, match => { time = match[1].toLowerCase() === 'midnight' ? [23, 59] : [12, 0]; });

  // The day. Short day names ("sun", "sat") only count after a word like "on" or "next",
  // so "buy sun cream" stays a name.
  const day = () =>
    take(`${LEAD}(today|tonight)`, () => { date = today; })
    || take(`${LEAD}(tomorrow|tmrw)`, () => { date = addDays(today, 1); })
    || take('in\\s+(\\d{1,3})\\s+(days?|weeks?|months?)', match => {
      const count = Number(match[1]), unit = match[2][0].toLowerCase();
      date = unit === 'm' ? new Date(today.getFullYear(), today.getMonth() + count, today.getDate()) : addDays(today, count * (unit === 'w' ? 7 : 1));
    })
    || take(`${LEAD}next\\s+(${DAY_WORD})`, match => {
      // The one in next week (weeks start on Monday), not simply the first one coming.
      const monday = addDays(today, 7 - ((today.getDay() + 6) % 7));
      date = addDays(monday, (dayIndex(match[1]) + 6) % 7);
    })
    || take(`${LEAD}next\\s+week`, () => { date = addDays(today, 7); })
    || take(`${LEAD}next\\s+month`, () => { date = new Date(today.getFullYear(), today.getMonth() + 1, today.getDate()); })
    || take(`(?:on|by|due|this)\\s+(${DAY_WORD})`, match => { date = coming(dayIndex(match[1])); })
    || take(`(${FULL_DAY})`, match => { date = coming(dayIndex(match[1])); })
    || take(`${LEAD}(\\d{4})-(\\d{1,2})-(\\d{1,2})`, match => calendarDay(Number(match[2]) - 1, Number(match[3]), Number(match[1])))
    || take(`${LEAD}(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, match => monthDay(match[1], match[2], match[3]))
    || take(`${LEAD}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORD})\\.?(?:,?\\s+(\\d{4}))?`, match => monthDay(match[2], match[1], match[3]))
    || take(`${LEAD}(\\d{1,2})/(\\d{1,2})(?:/(\\d{2}|\\d{4}))?`, match => {
      const year = match[3] ? Number(match[3].length === 2 ? `20${match[3]}` : match[3]) : null;
      return calendarDay(Number(match[1]) - 1, Number(match[2]), year);
    });
  const monthDay = (word, dayNumber, year) => calendarDay(MONTHS.indexOf(word.toLowerCase().slice(0, 3)), Number(dayNumber), year ? Number(year) : null);
  // A day with no year means the next time that day comes.
  const calendarDay = (month, dayNumber, year) => {
    if (month < 0 || month > 11 || dayNumber < 1 || dayNumber > 31) return false;
    let found = new Date(year ?? today.getFullYear(), month, dayNumber);
    if (found.getMonth() !== month) return false; // Feb 30
    if (year == null && found < today) found = new Date(today.getFullYear() + 1, month, dayNumber);
    date = found;
  };
  if (!date) day();

  // A time or a rhythm with no day starts today, or tomorrow once today's time has gone.
  if (!date && (time || out.repeat)) {
    date = today;
    if (time && new Date(today.getFullYear(), today.getMonth(), today.getDate(), time[0], time[1]) <= now) date = addDays(today, 1);
  }
  if (date) {
    out.hasTime = Boolean(time);
    out.due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), time ? time[0] : 23, time ? time[1] : 59);
    if (endTime) {
      // An end at or before the start (10pm-2am) is the next morning.
      const overnight = endTime[0] * 60 + endTime[1] <= time[0] * 60 + time[1] ? 1 : 0;
      out.ends = new Date(date.getFullYear(), date.getMonth(), date.getDate() + overnight, endTime[0], endTime[1]);
    }
  }

  const title = rest.replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,-]+$/g, '').replace(/\s+(on|by|due|at|for)$/i, '');
  out.title = title ? title[0].toUpperCase() + title.slice(1) : '';
  return out;
}

const REPEAT_WORDS = { daily: 'every day', weekly: 'every week', biweekly: 'every 2 weeks', monthly: 'every month', yearly: 'every year' };
/** 'every week', 'every month', … for showing what an item's rhythm is. */
export const repeatWords = kind => REPEAT_WORDS[kind] || '';
