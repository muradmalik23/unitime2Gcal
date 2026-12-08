'use strict';

const CALENDAR_SCOPE   = 'https://www.googleapis.com/auth/calendar';
const CALENDAR_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';
const CALENDARS_URL     = 'https://www.googleapis.com/calendar/v3/calendars';
const PURDUE_TZ        = 'America/Indiana/Indianapolis';

// ── Term + no-class dates ────────────────────────────────────────────────────
// Start/end Date objects for an event; a range like 12/14 - 01/08 rolls into year+1.
function eventDates(ev) {
  const r = ev.dateRange;
  const endYear = r.endMonth < r.startMonth ? ev.year + 1 : ev.year;
  return {
    start: new Date(ev.year, r.startMonth - 1, r.startDay),
    end:   new Date(endYear, r.endMonth - 1, r.endDay),
  };
}

// "Purdue Spring 2027" etc., from the earliest class start.
function termName(termStart) {
  const m = termStart.getMonth();
  const season = m <= 3 ? 'Spring' : m <= 6 ? 'Summer' : m <= 10 ? 'Fall' : 'Winter';
  return `Purdue ${season} ${termStart.getFullYear()}`;
}

// Purdue's six-digit term code: academic-year end + 10 Fall / 20 Spring / 30 Summer.
// Fall 2026 → '202710', Spring 2027 → '202720', Summer 2027 → '202730'. null for winter.
function termCode(termStart) {
  const m = termStart.getMonth(), y = termStart.getFullYear();
  if (m <= 3) return `${y}20`;
  if (m <= 6) return `${y}30`;
  if (m <= 10) return `${y + 1}10`;
  return null;
}

// Purdue no-class dates (YYYY-MM-DD) for the years a term touches, following the
// Registrar's pattern: fall break = Mon/Tue of week 8, spring break = Mon–Sat of
// week 10 (weeks counted from termStart), Thanksgiving Wed–Sat, MLK, Memorial,
// July 4 (observed), Labor Day, and the Dec 24 – Jan 1 closure. Juneteenth is a
// class day at Purdue. Matches the published calendars 2024-25 → 2028-29
// (see test/calendar.test.js); the preview lets the user edit the list for oddities.
function purdueNoClassDates(termStart, termEnd) {
  return Object.keys(purdueNoClassNames(termStart, termEnd)).sort();
}

// Same dates, mapped to the break or holiday each belongs to:
// { '2027-03-15': 'Spring Break', ... }
function purdueNoClassNames(termStart, termEnd) {
  const out = {};
  const add = (d, name, n = 1) => { for (let i = 0; i < n; i++) out[_ymd(_addDays(d, i))] ??= name; };
  const nth = (y, mon, dow, n) => {           // n-th weekday of month; n = -1 → last
    if (n > 0) { const d = new Date(y, mon, 1); return _addDays(d, (dow - d.getDay() + 7) % 7 + 7 * (n - 1)); }
    const d = new Date(y, mon + 1, 0); return _addDays(d, -((d.getDay() - dow + 7) % 7));
  };
  const monday = _addDays(termStart, -((termStart.getDay() + 6) % 7));

  for (let y = termStart.getFullYear() - 1; y <= termEnd.getFullYear(); y++) {
    add(nth(y, 0, 1, 3), 'MLK Day');
    add(nth(y, 4, 1, -1), 'Memorial Day');
    const j4 = new Date(y, 6, 4);                       // observed: Sat → Fri, Sun → Mon
    add(_addDays(j4, j4.getDay() === 6 ? -1 : j4.getDay() === 0 ? 1 : 0), 'Independence Day');
    add(nth(y, 8, 1, 1), 'Labor Day');
    add(_addDays(nth(y, 10, 4, 4), -1), 'Thanksgiving Break', 4);   // Wed–Sat
    add(new Date(y, 11, 24), 'Winter Closure', 9);                   // Dec 24 – Jan 1
  }
  if (termStart.getMonth() === 0) add(_addDays(monday, 63), 'Spring Break', 6);
  if (termStart.getMonth() === 7) add(_addDays(monday, 49), 'Fall Break', 2);
  return out;
}

function _addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function _ymd(d) { return _localDT(d, '00:00').slice(0, 10); }

const _calendarIds = {};

// Finds the calendar named `name` (e.g. "Purdue Spring 2027"), creating it if
// needed. Cached per name for the session.
async function _resolveCalendarId(accessToken, name) {
  if (_calendarIds[name]) return _calendarIds[name];

  const headers = { 'Authorization': 'Bearer ' + accessToken };

  const listResp = await fetch(CALENDAR_LIST_URL, { headers });
  const listData = await listResp.json();
  if (!listResp.ok) throw { result: listData };

  const existing = listData.items?.find(c => c.summary === name);
  if (existing) return (_calendarIds[name] = existing.id);

  const createResp = await fetch(CALENDARS_URL, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: name, timeZone: PURDUE_TZ }),
  });
  const createData = await createResp.json();
  if (!createResp.ok) throw { result: createData };

  return (_calendarIds[name] = createData.id);
}

// Builds the Calendar API event body. noClassDates: ['YYYY-MM-DD', ...].
async function buildEventResource(ev, noClassDates) {
  const typeName = TYPE_NAMES[ev.type] || ev.type || '';
  const title = [ev.subject, ev.course, typeName ? `– ${typeName}` : '']
    .filter(Boolean).join(' ');

  const { start: startDate, end: endDate } = eventDates(ev);
  const first     = _firstOccurrence(startDate, ev.days);

  const dtStart = _localDT(first, ev.startTime);
  const dtEnd   = _localDT(first, ev.endTime);
  const rrule   = _rrule(endDate, ev.days);
  const exdate  = _holidayExdates(noClassDates, startDate, endDate, ev.days, ev.startTime);

  const code     = ev.room ? ev.room.split(' ')[0].toUpperCase() : '';
  const roomNum  = ev.room ? ev.room.split(' ').slice(1).join(' ') : '';
  const building = await resolveBuilding(code);

  // console.log(`Adding to calendar: ${title} (${dtStart} – ${dtEnd}) at ${ev.room || 'TBA'}`);
  // console.log(`Building: ${building ? building.name : 'Unknown'} (${building?.address || 'No address'})`);

  let description = '';
  if (building) {
    description = building.name;
    if (roomNum) description += `\nRoom ${roomNum}`;
  } else if (ev.room) {
    description = `Location: ${ev.room}`;
  }
  if (ev.instructor) description += `\n\nInstructor: ${ev.instructor}`;
  if (ev.crn)        description += `\nCRN/Section: ${ev.crn}`;

  // Name + address (not just a bare address) so the geocoder pins the
  // actual building instead of an arbitrary point on the street.
  // Room number stays out of it — it breaks the map pin.
  const location = building
    ? (building.address ? `${building.name}, ${building.address}` : `${building.name}, Purdue University, West Lafayette, IN 47907`)
    : (ev.room || '');

  return {
    summary:     title,
    location,
    description: description.trim(),
    start:       { dateTime: dtStart, timeZone: PURDUE_TZ },
    end:         { dateTime: dtEnd,   timeZone: PURDUE_TZ },
    recurrence:  exdate ? [rrule, exdate] : [rrule],
  };
}

async function calendarCreateEvent(ev, accessToken, calendarName, noClassDates) {
  const resource   = await buildEventResource(ev, noClassDates);
  const calendarId = await _resolveCalendarId(accessToken, calendarName);
  const eventsUrl   = `${CALENDARS_URL}/${encodeURIComponent(calendarId)}/events`;

  const resp = await fetch(eventsUrl, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(resource),
  });
  const data = await resp.json();
  if (!resp.ok) throw { result: data };
  return data;
}

function _firstOccurrence(startDate, days) {
  const targets = days.map(d => DAY_TO_JS[d]);
  const d = new Date(startDate);
  for (let i = 0; i < 7; i++) {
    if (targets.includes(d.getDay())) return new Date(d);
    d.setDate(d.getDate() + 1);
  }
  return new Date(startDate);
}

// UNTIL is UTC: 05:59Z the next day = end of the last day in Indiana time
// (a bare T235959Z would drop evening classes on the last day).
function _rrule(endDate, days) {
  const byday = days.map(d => DAY_TO_RRULE[d]).join(',');
  const until = _ymd(_addDays(endDate, 1)).replace(/-/g, '');
  return `RRULE:FREQ=WEEKLY;UNTIL=${until}T055959Z;BYDAY=${byday}`;
}

// Excludes any no-class date that both falls in [startDate, endDate]
// and lands on a day this event meets. Returns an EXDATE recurrence line, or
// '' if none apply.
function _holidayExdates(noClassDates, startDate, endDate, days, time) {
  const targets = days.map(d => DAY_TO_JS[d]);
  const dates = noClassDates
    .map(s => new Date(s + 'T00:00:00'))
    .filter(d => d >= startDate && d <= endDate && targets.includes(d.getDay()))
    .map(d => _localDT(d, time).replace(/[-:]/g, ''));

  return dates.length ? `EXDATE;TZID=${PURDUE_TZ}:${dates.join(',')}` : '';
}

function _localDT(date, time) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}T${time}:00`;
}

// ── .ics export ──────────────────────────────────────────────────────────────
// Turns Calendar API event bodies (from buildEventResource) into one iCalendar
// file. Outlook needs the VTIMEZONE block to honor TZID; Indiana has followed
// US Eastern DST rules since 2006.
const _VTIMEZONE = [
  'BEGIN:VTIMEZONE', `TZID:${PURDUE_TZ}`,
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT',
  'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST',
  'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
];

function buildICS(resources, calendarName) {
  const esc   = s => String(s || '').replace(/\\/g, '\\\\').replace(/[;,]/g, m => '\\' + m).replace(/\r?\n/g, '\\n');
  const ics   = dt => dt.replace(/[-:]/g, '');                 // 2027-01-11T09:30:00 → 20270111T093000
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//unitime2Gcal//EN', 'CALSCALE:GREGORIAN',
                 `X-WR-CALNAME:${esc(calendarName)}`, `X-WR-TIMEZONE:${PURDUE_TZ}`, ..._VTIMEZONE];
  resources.forEach((r, i) => lines.push(
    'BEGIN:VEVENT',
    `UID:${stamp}-${i}@unitime2gcal`,
    `DTSTAMP:${stamp}`,
    `DTSTART;TZID=${PURDUE_TZ}:${ics(r.start.dateTime)}`,
    `DTEND;TZID=${PURDUE_TZ}:${ics(r.end.dateTime)}`,
    ...r.recurrence,
    `SUMMARY:${esc(r.summary)}`,
    `LOCATION:${esc(r.location)}`,
    `DESCRIPTION:${esc(r.description)}`,
    'END:VEVENT'));
  lines.push('END:VCALENDAR');
  // RFC 5545: CRLF line endings, lines folded at 75 chars with a leading space.
  // ponytail: folds by UTF-16 chars, not octets; fine for this ASCII-heavy text.
  return lines.map(l => l.match(/.{1,74}/g).join('\r\n ')).join('\r\n') + '\r\n';
}
