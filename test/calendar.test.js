// Run: node test/calendar.test.js
// Checks the computed no-class dates against Purdue Registrar's published calendars
// (purdue.edu/registrar/calendars, read 2026-12-08) and one end-to-end event body.
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = ['buildings.js', 'purdue-api.js', 'parser.js', 'calendar.js']
  .map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8').replace("'use strict';", ''))
  .join('\n');
const api = new Function('fetch', src + '; return { purdueNoClassDates, buildEventResource, termName, eventDates, parseScheduleText, buildICS, termCode, boilerClassesLink, sectionsFromPurdueIo };')(
  async () => ({ ok: false }));

const d = s => new Date(s + 'T00:00:00');
const range = (a, n) => Array.from({ length: n }, (_, i) => { const x = d(a); x.setDate(x.getDate() + i); return x.toLocaleDateString('en-CA'); });

// [first day, last day, published no-class dates that fall within classes]
const published = [
  ['2024-08-19', '2024-12-07', ['2024-09-02', ...range('2024-10-07', 2), ...range('2024-11-27', 4)]],
  ['2025-01-13', '2025-05-03', ['2025-01-20', ...range('2025-03-17', 6)]],
  ['2025-08-25', '2025-12-13', ['2025-09-01', ...range('2025-10-13', 2), ...range('2025-11-26', 4)]],
  ['2026-01-12', '2026-05-02', ['2026-01-19', ...range('2026-03-16', 6)]],
  ['2026-05-18', '2026-08-07', ['2026-05-25', '2026-07-03']],
  ['2026-08-24', '2026-12-12', ['2026-09-07', ...range('2026-10-12', 2), ...range('2026-11-25', 4)]],
  ['2027-01-11', '2027-05-01', ['2027-01-18', ...range('2027-03-15', 6)]],
  ['2027-05-10', '2027-08-13', ['2027-05-31', '2027-07-05']],
  ['2027-08-23', '2027-12-11', ['2027-09-06', ...range('2027-10-11', 2), ...range('2027-11-24', 4)]],
  ['2028-01-10', '2028-04-29', ['2028-01-17', ...range('2028-03-13', 6)]],
  ['2028-05-15', '2028-08-04', ['2028-05-29', '2028-07-04']],
  ['2028-08-21', '2028-12-09', ['2028-09-04', ...range('2028-10-09', 2), ...range('2028-11-22', 4)]],
  ['2029-01-08', '2029-04-28', ['2029-01-15', ...range('2029-03-12', 6)]],
];
for (const [a, b, want] of published) {
  const got = api.purdueNoClassDates(d(a), d(b)).filter(x => x >= a && x <= b);
  assert.deepStrictEqual(got, want.sort(), `term starting ${a}`);
}

// Spring 2027 MWF lecture, parsed from a UniTime-style paste.
const paste = 'Subject\tCourse\tType\tCRN-Section\tDays\tStart\tEnd\tDate\tRoom\n' +
              'ME\t20000\tLEC\t12345-001\tMWF\t9:30a\t10:20a\t01/11 - 05/01\tWALC 1055';
const [ev] = api.parseScheduleText(paste, 2027).events;
const { start, end } = api.eventDates(ev);
assert.strictEqual(api.termName(start), 'Purdue Spring 2027');
api.buildEventResource(ev, api.purdueNoClassDates(start, end)).then(r => {
  assert.strictEqual(r.start.dateTime, '2027-01-11T09:30:00');
  assert.strictEqual(r.recurrence[0], 'RRULE:FREQ=WEEKLY;UNTIL=20270502T055959Z;BYDAY=MO,WE,FR');
  assert.strictEqual(r.recurrence[1],
    'EXDATE;TZID=America/Indiana/Indianapolis:20270118T093000,20270315T093000,20270317T093000,20270319T093000');

  // Winter session crossing New Year's rolls the end into the next year.
  const w = api.eventDates({ year: 2026, dateRange: { startMonth: 12, startDay: 14, endMonth: 1, endDay: 8 } });
  assert.strictEqual(w.end.getFullYear(), 2027);

  // .ics export: valid structure, CRLF, folded lines, recurrence + exclusions kept.
  const out = api.buildICS([r], 'Purdue Spring 2027');
  const lines = out.split('\r\n');
  assert.ok(!/[^\r]\n/.test(out), 'bare LF in .ics');
  assert.ok(lines.every(l => l.length <= 75), 'unfolded line');
  const flat = out.replace(/\r\n /g, '');
  for (const want of ['BEGIN:VCALENDAR', 'BEGIN:VTIMEZONE', 'X-WR-CALNAME:Purdue Spring 2027',
                      'DTSTART;TZID=America/Indiana/Indianapolis:20270111T093000',
                      'DTEND;TZID=America/Indiana/Indianapolis:20270111T102000',
                      r.recurrence[0], r.recurrence[1], 'SUMMARY:ME 20000', 'END:VCALENDAR'])
    assert.ok(flat.includes(want), 'missing ' + want);
  // Term codes and the BoilerClasses link. The expected string is one their
  // /api/shared-plan resolved to CS 15900 + MA 26100 on 2026-12-08.
  assert.strictEqual(api.termCode(d('2026-08-24')), '202710');
  assert.strictEqual(api.termCode(d('2027-01-11')), '202720');
  assert.strictEqual(api.termCode(d('2027-05-10')), '202730');
  assert.strictEqual(api.boilerClassesLink(
    [{ subject: 'CS', course: '15900', crn: '' }, { subject: 'MA', course: '26100', crn: '' }], '202720'),
    'https://boilerclasses.com/schedule?s=AqAVAgAHQ1MxNTkwMBAHTUEyNjEwMAA');
  // Purdue.io sections → editor autofill (shape as returned on 2026-12-08).
  assert.deepStrictEqual(api.sectionsFromPurdueIo({ value: [
    { Crn: '35143', Type: 'Lecture', Meetings: [{ Type: 'Lecture', DaysOfWeek: 'Tuesday, Thursday', StartTime: '16:30:00.0000000', Duration: 'PT50M',
      Instructors: [{ Name: 'Xiaojin Liu' }], Room: { Number: '1030', Building: { ShortCode: 'DCDH' } } }] },
    { Crn: '10128', Type: 'Laboratory', Meetings: [{ Type: 'Laboratory', DaysOfWeek: 'Thursday', StartTime: '09:30:00.0000000', Duration: 'PT1H50M', Instructors: [], Room: null }] },
    { Crn: '99999', Type: 'Lecture', Meetings: [{ Type: 'Lecture', DaysOfWeek: null, StartTime: null, Duration: null }] },
  ] }), [
    { crn: '35143', type: 'Lecture', days: ['T', 'R'], startTime: '16:30', endTime: '17:20', room: 'DCDH 1030', instructor: 'Xiaojin Liu' },
    { crn: '10128', type: 'Laboratory', days: ['R'], startTime: '09:30', endTime: '11:20', room: '', instructor: '' },
  ]);
  console.log('ok');
});
