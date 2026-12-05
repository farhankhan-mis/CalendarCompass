import assert from 'node:assert/strict';
import { parseIcs } from './ics-parser.js';

const sample = `BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VEVENT\r
UID:assignment-42\r
DTSTART:20261210T235900Z\r
SUMMARY:[BUS 101] Final Project\r
DESCRIPTION:Submit the report\\nand slides\r
URL:https://canvas.example.edu/courses/1/assignments/42\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:quiz-7\r
DTSTART;VALUE=DATE:20261212\r
SUMMARY:Quiz 7\r
CATEGORIES:ECON 202\r
END:VEVENT\r
END:VCALENDAR`;

const events = parseIcs(sample);
assert.equal(events.length, 2);
assert.equal(events[0].title, 'Final Project');
assert.equal(events[0].course, 'BUS 101');
assert.equal(events[0].description, 'Submit the report\nand slides');
assert.equal(events[1].course, 'ECON 202');
assert.match(events[1].due, /^2026-12-1[23]T/); // local date serialized to UTC
console.log('ICS parser tests passed.');

// Canvas writes the course after the title.
const canvasStyle = parseIcs([
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT', 'UID:event-assignment-9', 'DTSTART:20261210T235900Z', 'SUMMARY:Homework 3 [MATH-101-01]',
  'DESCRIPTION:Path C:\\new\, part 2', 'URL:javascript:alert(1)',
  'BEGIN:VALARM', 'DESCRIPTION:Reminder', 'END:VALARM', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:only-bracket', 'DTSTART:20261211T120000Z', 'SUMMARY:[Reading]', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:folded', 'DTSTART:20261211T130000Z', 'SUMMARY:A long ti', ' tle [BIO 1]',
  'URL:https://canvas.example.edu/x', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:undated', 'SUMMARY:No date', 'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n'));
assert.equal(canvasStyle.length, 3, 'events without a date are skipped');
assert.equal(canvasStyle[0].title, 'Homework 3');
assert.equal(canvasStyle[0].course, 'MATH-101-01');
assert.equal(canvasStyle[0].description, 'Path C:\new, part 2', 'escaped backslash is not read as a newline');
assert.equal(canvasStyle[0].url, '', 'non-http links are dropped');
assert.equal(canvasStyle[1].title, '[Reading]', 'a summary that is only a bracket keeps its text');
assert.equal(canvasStyle[1].course, 'Canvas');
assert.equal(canvasStyle[2].title, 'A long title', 'folded lines are joined');
assert.equal(canvasStyle[2].course, 'BIO 1');
assert.equal(canvasStyle[2].url, 'https://canvas.example.edu/x');
console.log('Canvas-format parser tests passed.');
