'use strict';

const CALENDAR_SCOPE   = 'https://www.googleapis.com/auth/calendar';
const CALENDAR_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';
const CALENDARS_URL     = 'https://www.googleapis.com/calendar/v3/calendars';
const CALENDAR_NAME     = 'Purdue Fall 2026';
const PURDUE_TZ        = 'America/Indiana/Indianapolis';

// No-class dates for Fall 2026 (Purdue Registrar academic calendar).
// ponytail: single semester hardcoded — add next semester's dates here when it rolls over.
const PURDUE_HOLIDAYS = [
  '2026-09-07', // Labor Day
  '2026-10-12', '2026-10-13', // Fall Break
  '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', // Thanksgiving Break
];

let _calendarId = null;

// Finds the "Purdue Fall 2026" calendar, creating it if it doesn't exist yet.
// Cached in-memory so it's only looked up once per session.
async function _resolveCalendarId(accessToken) {
  if (_calendarId) return _calendarId;

  const headers = { 'Authorization': 'Bearer ' + accessToken };

  const listResp = await fetch(CALENDAR_LIST_URL, { headers });
  const listData = await listResp.json();
  if (!listResp.ok) throw { result: listData };

  const existing = listData.items?.find(c => c.summary === CALENDAR_NAME);
  if (existing) {
    _calendarId = existing.id;
    return _calendarId;
  }

  const createResp = await fetch(CALENDARS_URL, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: CALENDAR_NAME, timeZone: PURDUE_TZ }),
  });
  const createData = await createResp.json();
  if (!createResp.ok) throw { result: createData };

  _calendarId = createData.id;
  return _calendarId;
}

async function calendarCreateEvent(ev, accessToken) {
  const typeName = TYPE_NAMES[ev.type] || ev.type || '';
  const title = [ev.subject, ev.course, typeName ? `– ${typeName}` : '']
    .filter(Boolean).join(' ');

  const startDate = new Date(ev.year, ev.dateRange.startMonth - 1, ev.dateRange.startDay);
  const endDate   = new Date(ev.year, ev.dateRange.endMonth   - 1, ev.dateRange.endDay);
  const first     = _firstOccurrence(startDate, ev.days);

  const dtStart = _localDT(first, ev.startTime);
  const dtEnd   = _localDT(first, ev.endTime);
  const rrule   = _rrule(endDate, ev.days);
  const exdate  = _holidayExdates(startDate, endDate, ev.days, ev.startTime);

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

  const resource = {
    summary:     title,
    location,
    description: description.trim(),
    start:       { dateTime: dtStart, timeZone: PURDUE_TZ },
    end:         { dateTime: dtEnd,   timeZone: PURDUE_TZ },
    recurrence:  exdate ? [rrule, exdate] : [rrule],
  };

  const calendarId = await _resolveCalendarId(accessToken);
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

function _rrule(endDate, days) {
  const byday = days.map(d => DAY_TO_RRULE[d]).join(',');
  const y = endDate.getFullYear();
  const m = String(endDate.getMonth() + 1).padStart(2, '0');
  const d = String(endDate.getDate()).padStart(2, '0');
  return `RRULE:FREQ=WEEKLY;UNTIL=${y}${m}${d}T235959Z;BYDAY=${byday}`;
}

// Excludes any PURDUE_HOLIDAYS date that both falls in [startDate, endDate]
// and lands on a day this event meets. Returns an EXDATE recurrence line, or
// '' if none apply.
function _holidayExdates(startDate, endDate, days, time) {
  const targets = days.map(d => DAY_TO_JS[d]);
  const dates = PURDUE_HOLIDAYS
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
