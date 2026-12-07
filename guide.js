// "Already have a calendar?": the steps for bringing one in from each place people keep them.
// Plain data, so the tests can check every guide is complete and points at a real page.
// `section` is the part of the app it ends in, `go` the page and what the last button does there:
// 'canvasFile' and 'lifeFile' open the file chooser, 'paste' puts the cursor in the paste box.

export const GUIDES = [
  {
    id: 'canvas', section: 'canvas', name: 'Canvas', hint: 'Schoolwork from your classes',
    title: 'From Canvas',
    steps: [
      'Open Canvas in a web browser and sign in the way you normally do. A phone browser works; the Canvas phone app does not have this option.',
      'Open <strong>Calendar</strong> from the Canvas menu.',
      'Find <strong>Calendar Feed</strong>. On a computer it is at the bottom right of the calendar; on a phone, scroll to the bottom of the page.',
      'A small box opens with a link in it. Choose the link to download a file whose name ends in <strong>.ics</strong>. You do not need to copy the link or paste it anywhere.',
      'Come back here and choose the button below, then pick that file.'
    ],
    notes: ['The app only reads the file. It never asks for your Canvas password or the feed link.', 'When your classes post new work, download the file again and add it again. Nothing is duplicated, and dates that changed are updated.'],
    go: { hash: 'canvas/calendars', does: 'canvasFile', label: 'I have the file: choose it' }
  },
  {
    id: 'google', section: 'life', name: 'Google Calendar', hint: 'Needs a computer for one step',
    title: 'From Google Calendar',
    steps: [
      'On a computer, open <strong>calendar.google.com</strong>. The phone app cannot do this part.',
      'Click the <strong>gear</strong> at the top right, then <strong>Settings</strong>.',
      'In the list on the left choose <strong>Import &amp; export</strong>, then <strong>Export</strong>. A file ending in .zip downloads.',
      'Open the .zip (double-click it). Inside is one file ending in <strong>.ics</strong> for each of your calendars.',
      'Come back here, choose the button below, and pick the .ics file for the calendar you want. Repeat for any others.'
    ],
    notes: ['It is a one-time copy. Something you add to Google Calendar later will not appear here by itself; export and add the file again, and nothing is duplicated.', 'Entries that are already over are left out.'],
    go: { hash: 'life/import', does: 'lifeFile', label: 'I have the file: choose it' }
  },
  {
    id: 'apple', section: 'life', name: 'Apple Calendar', hint: 'Needs a Mac; an iPhone cannot export',
    title: 'From Apple Calendar',
    steps: [
      'On a Mac, open the <strong>Calendar</strong> app.',
      'In the sidebar on the left, click the name of the calendar you want. If there is no sidebar, choose <strong>View</strong>, then <strong>Show Calendar List</strong>.',
      'In the menu bar choose <strong>File</strong>, then <strong>Export</strong>, then <strong>Export…</strong>, and save the file. Its name ends in <strong>.ics</strong>.',
      'Come back here on the Mac, choose the button below, and pick that file. To do it on your phone instead, send the file to yourself first (AirDrop or email), save it to Files, then pick it.'
    ],
    notes: ['The iPhone and iPad have no export. With no Mac, go back and choose “A list in my notes” to type or paste your items instead.', 'It is a one-time copy: later changes in Apple Calendar do not follow.'],
    go: { hash: 'life/import', does: 'lifeFile', label: 'I have the file: choose it' }
  },
  {
    id: 'outlook', section: 'life', name: 'Outlook', hint: 'On the web, or the Windows program',
    title: 'From Outlook',
    steps: [
      '<strong>Outlook on the web:</strong> choose the <strong>gear</strong>, then <strong>Calendar</strong>, then <strong>Shared calendars</strong>.',
      'Under <strong>Publish a calendar</strong>, pick the calendar, choose <strong>Can view all details</strong>, then <strong>Publish</strong>.',
      'Two links appear. Click the <strong>ICS</strong> link and choose <strong>Download</strong>. The file’s name ends in .ics.',
      '<strong>Classic Outlook for Windows instead:</strong> <strong>File</strong>, <strong>Open &amp; Export</strong>, <strong>Import/Export</strong>, <strong>Export to a file</strong>, <strong>Comma Separated Values</strong>, pick <strong>Calendar</strong>, and save. That file ends in .csv, which works too.',
      'Come back here, choose the button below, and pick the file.'
    ],
    notes: ['A work or school account may have publishing switched off. If the option is missing, use the Windows program or paste a list.', 'It is a one-time copy: later changes in Outlook do not follow.'],
    go: { hash: 'life/import', does: 'lifeFile', label: 'I have the file: choose it' }
  },
  {
    id: 'other', section: 'life', name: 'TimeTree or another app', hint: 'Apps that cannot save a calendar file',
    title: 'From TimeTree or another app',
    steps: [
      'Some apps, TimeTree among them, have no way to save your calendar as a file. Look in the app’s settings for <strong>Export</strong> first: if it offers an .ics file, use that with “I have a file” below.',
      'Otherwise, open that app next to this one, or on another device.',
      'Choose the button below. In the paste box, type one line for each thing, in plain words: <strong>Dentist tuesday 3pm-4pm</strong>, or <strong>Rent Dec 31 every month #Bills</strong>.',
      'Choose <strong>Show what was found</strong>, check the list, then choose <strong>Add</strong>.'
    ],
    notes: ['Start with what is coming up in the next few weeks. You can add more lines at any time.'],
    go: { hash: 'life/import', does: 'paste', label: 'Open the paste box' },
    also: { hash: 'life/import', does: 'lifeFile', label: 'I have a file' }
  },
  {
    id: 'notes', section: 'life', name: 'A list in my notes', hint: 'Notes, Reminders, a document, a text',
    title: 'From a list you already wrote',
    steps: [
      'Open the note or document and copy the list.',
      'Choose the button below and paste it into the box. Each line becomes one item; bullets, numbers and tick boxes at the start of a line are ignored.',
      'To give a line a day, a time or a list, write it in plain words: <strong>Call the bank friday 10am #Bills</strong>. Lines without a day come in with no date.',
      'Choose <strong>Show what was found</strong>, check the list, then choose <strong>Add</strong>.'
    ],
    notes: ['A list saved as a .txt file, or a spreadsheet saved as .csv, can be chosen as a file instead.'],
    go: { hash: 'life/import', does: 'paste', label: 'Open the paste box' },
    also: { hash: 'life/import', does: 'lifeFile', label: 'I have a file' }
  }
];
