'use strict';

const _PURDUE_IO = 'https://api.purdue.io/odata';

// Memory cache: shortCode → { name } | null
const _bldCache = {};

// Returns { name, address } (address may be empty) or null.
// Checks hardcoded PURDUE_BUILDINGS first; falls back to api.purdue.io.

async function resolveBuilding(shortCode) {
  if (!shortCode) return null;
  const code = shortCode.toUpperCase();

  if (PURDUE_BUILDINGS[code]) return PURDUE_BUILDINGS[code];
  if (code in _bldCache)      return _bldCache[code];

  try {
    const url  = `${_PURDUE_IO}/Buildings?$filter=ShortCode eq '${code}'&$select=ShortCode,Name`;
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(tid);

    if (!resp.ok) { _bldCache[code] = null; return null; }

    const data = await resp.json();
    const b    = data.value?.[0];
    const result = b ? { name: b.Name, address: '' } : null;
    _bldCache[code] = result;
    return result;
  } catch {
    _bldCache[code] = null;
    return null;
  }
}

// Sync check; returns cached result only (no fetch).
// Used by the preview renderer after the first calendar add warms the cache.
function cachedBuilding(shortCode) {
  if (!shortCode) return null;
  const code = shortCode.toUpperCase();
  return PURDUE_BUILDINGS[code] || _bldCache[code] || null;
}

// Pre-warm the cache for a list of events (fire-and-forget).
// Called after parse so the preview can show building names sooner.
function prefetchBuildings(events, onReady) {
  const unknown = [...new Set(
    events
      .map(ev => ev.room?.split(' ')[0]?.toUpperCase())
      .filter(code => code && !PURDUE_BUILDINGS[code] && !(code in _bldCache))
  )];
  if (!unknown.length) return;

  Promise.allSettled(unknown.map(code => resolveBuilding(code)))
    .then(() => onReady?.());
}

// ── Course info ──────────────────────────────────────────────────────────────
// Official titles and credit hours for every course on the schedule, in one
// Purdue.io request (it allows cross-origin reads). Resolves to
// { 'CS 15900': { title, credits }, ... }; an empty object if the request fails.
async function fetchCourseInfo(events, term) {
  const courses = [...new Map(events.map(ev => [`${ev.subject} ${ev.course}`, ev])).values()]
    .filter(ev => /^[A-Z]+$/i.test(ev.subject) && /^\d+$/.test(ev.course));
  if (!courses.length) return {};

  const q = s => s.replace(/'/g, "''");
  const match = courses.map(ev => `(Subject/Abbreviation eq '${q(ev.subject.toUpperCase())}' and Number eq '${q(ev.course)}')`).join(' or ');
  const filter = term ? `Classes/any(c: c/Term/Code eq '${term}') and (${match})` : match;
  const url = `${_PURDUE_IO}/Courses?$filter=${encodeURIComponent(filter)}` +
              `&$select=Number,Title,CreditHours&$expand=${encodeURIComponent('Subject($select=Abbreviation)')}`;
  try {
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(tid);
    if (!resp.ok) return {};
    const out = {};
    for (const c of (await resp.json()).value || []) {
      const key = `${c.Subject?.Abbreviation} ${c.Number}`;
      out[key] ??= { title: c.Title, credits: c.CreditHours };   // first listing wins
    }
    return out;
  } catch {
    return {};
  }
}

// ── BoilerClasses share link ────────────────────────────────────────────────
// Opens this schedule in BoilerClasses' planner (grades, professors, seats).
// Port of encodeSchedule from github.com/boilerclasses/boilerclasses
// src/lib/scheduleShare.js (MIT, version 2): varints, then base64url.
//   version, term - 200000, course count, per course: colour << 4 | CRN count,
//   then the CRNs (or the course code when there are none), then block count (0).
// ponytail: tracks their format version 2; if their links stop opening, re-port it.
function boilerClassesLink(events, term) {
  if (!term) return null;
  const bytes = [];
  const num = v => { let r = Math.max(0, Math.floor(v)); while (r >= 0x80) { bytes.push((r & 0x7f) | 0x80); r = Math.floor(r / 0x80); } bytes.push(r); };
  const txt = s => { const e = new TextEncoder().encode(s); num(e.length); bytes.push(...e); };

  const courses = new Map();   // 'CS15900' → [crn, ...]
  for (const ev of events) {
    const code = `${ev.subject}${ev.course}`.toUpperCase().replace(/\s+/g, '');
    const crn  = parseInt(String(ev.crn || '').split('-')[0], 10);
    if (!courses.has(code)) courses.set(code, []);
    if (crn && !courses.get(code).includes(crn)) courses.get(code).push(crn);
  }

  num(2); num(Number(term) - 200000); num(courses.size);
  [...courses].forEach(([code, crns], i) => {
    crns = crns.slice(0, 15);
    num(((i & 0xf) << 4) | crns.length);
    crns.length ? crns.forEach(num) : txt(code);
  });
  num(0);

  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return 'https://boilerclasses.com/schedule?s=' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ── Sections, for the class editor's autofill ───────────────────────────────
// Every listed meeting of one course in one term:
// [{ crn, type, days: ['T','R'], startTime: '16:30', endTime: '17:20', room: 'DCDH 1030', instructor }]
const _sectionCache = {};
const _DAY_LETTER = { Monday: 'M', Tuesday: 'T', Wednesday: 'W', Thursday: 'R', Friday: 'F', Saturday: 'S', Sunday: 'U' };

function sectionsFromPurdueIo(json) {
  const out = [];
  for (const s of json.value || []) for (const m of s.Meetings || []) {
    if (!m.StartTime || !m.Duration) continue;                    // TBA meetings
    const [h, min] = m.StartTime.split(':').map(Number);
    const d = m.Duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?/) || [];
    const end = h * 60 + min + (+d[1] || 0) * 60 + (+d[2] || 0);
    const hhmm = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    out.push({
      crn: s.Crn,
      type: m.Type || s.Type || '',
      days: (m.DaysOfWeek || '').split(',').map(x => _DAY_LETTER[x.trim()]).filter(Boolean),
      startTime: hhmm(h * 60 + min),
      endTime: hhmm(end),
      room: [m.Room?.Building?.ShortCode, m.Room?.Number].filter(Boolean).join(' '),
      instructor: (m.Instructors || []).map(i => i.Name).join(', '),
    });
  }
  return out;
}

async function fetchSections(subject, course, term) {
  const k = `${term}|${subject}|${course}`;
  if (k in _sectionCache) return _sectionCache[k];
  const q = s => String(s).toUpperCase().replace(/'/g, "''");
  const filter = `Class/Term/Code eq '${term}' and Class/Course/Number eq '${q(course)}' and Class/Course/Subject/Abbreviation eq '${q(subject)}'`;
  const expand = 'Meetings($select=DaysOfWeek,StartTime,Duration,Type;$expand=Instructors($select=Name),Room($select=Number;$expand=Building($select=ShortCode)))';
  const url = `${_PURDUE_IO}/Sections?$filter=${encodeURIComponent(filter)}&$select=Crn,Type&$expand=${encodeURIComponent(expand)}`;
  try {
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), 10000);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(tid);
    if (!resp.ok) return [];
    return (_sectionCache[k] = sectionsFromPurdueIo(await resp.json()));
  } catch {
    return [];
  }
}
