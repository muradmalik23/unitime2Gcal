'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
let parsedEvents  = [];
const excluded    = new Set();     // ids of classes the user left out (survive re-parse)
const edits       = new Map();     // id → { days, startTime, endTime, room, instructor } the user changed
// From November on, people are pasting next spring's schedule.
let currentYear   = new Date().getFullYear() + (new Date().getMonth() >= 10 ? 1 : 0);
let clientId      = window.CLIENT_ID;
let calendarName  = '';
let termStart     = null;
let termEnd       = null;
let courseInfo    = {};          // 'CS 15900' → { title, credits } from Purdue.io; null while loading
let _infoAsk      = 0;           // newest course-info request
let daysOff       = new Map();   // 'YYYY-MM-DD' → break name; the source of truth for skipped days
let tokenClient   = null;
let _pendingAdd   = false;
let _accessToken  = null;

// ── DOM helpers ───────────────────────────────────────────────────────────────
const $       = id => document.getElementById(id);
const show    = id => $(id).classList.remove('hidden');
const hide    = id => $(id).classList.add('hidden');
const setHTML = (id, html) => { $(id).innerHTML = html; };
const esc     = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const _key    = ev => `${ev.subject}|${ev.course}|${ev.crn}|${ev.days.join('')}|${ev.startTime}`;
const _active = () => parsedEvents.filter(ev => !excluded.has(ev.id));

// ── Boot ──────────────────────────────────────────────────────────────────────
// Called by index.html after all scripts have loaded
async function appInit() {
  _buildYearOptions();
  _renderWeek();
  _renderDaysOff();

  // Wiring first: the .ics download works without Google.
  let t;
  $('schedule-textarea').addEventListener('input', () => { clearTimeout(t); t = setTimeout(_runParse, 150); });
  $('year-select').addEventListener('change', e => { currentYear = parseInt(e.target.value); _runParse(); });
  $('termcal').addEventListener('click', e => {
    const c = e.target.closest('.tc-day');
    if (!c || c.disabled) return;
    daysOff.has(c.dataset.date) ? daysOff.delete(c.dataset.date) : daysOff.set(c.dataset.date, 'Day off');
    _renderDaysOff();
  });
  $('daysoff-reset').addEventListener('click', () => { _setTerm(parsedEvents); _renderDaysOff(); });
  $('add-calendar-btn').addEventListener('click', _handleAddAll);
  $('ics-btn').addEventListener('click', _handleDownloadICS);
  $('signin-btn').addEventListener('click', _requestAuth);
  $('signout-btn').addEventListener('click', _handleSignOut);
  $('week-body').addEventListener('click', e => {
    const b = e.target.closest('.block');
    if (b) _openEditor(b.dataset.key);
  });
  _wireEditor();

  // Ensure CLIENT_ID is configured. Without it, only the .ics download is offered.
  if (!_hasClientId()) await _loadEnvClientId();
  clientId = window.CLIENT_ID;
  if (!_hasClientId()) {
    hide('auth-loading');
    hide('signin-btn');
    hide('add-calendar-btn');
    $('dest-note').textContent = 'Google Calendar is off: no Client ID is set (see README). The .ics download still works.';
    return;
  }

  setTimeout(_initGoogleAPIs, 0);
}

function _hasClientId() {
  return window.CLIENT_ID && !String(window.CLIENT_ID).includes('REPLACE');
}

// Reads GOOGLE_CLIENT_ID (or CLIENT_ID) from .env next to index.html. Only works
// when a local dev server serves the file (python -m http.server does).
// ponytail: plain fetch, no build step; a hosted deploy should use config.js instead.
async function _loadEnvClientId() {
  try {
    const resp = await fetch('.env', { cache: 'no-store' });
    if (!resp.ok) return;
    const m = (await resp.text()).match(/^\s*(?:GOOGLE_)?CLIENT_ID\s*=\s*["']?([^"'\s#]+)/m);
    if (m) window.CLIENT_ID = m[1];
  } catch { /* no .env: fall through to the not-configured message */ }
}

function _initGoogleAPIs() {
  try {
    if (typeof google === 'undefined' || typeof google.accounts === 'undefined') {
      _showError('Google sign-in did not load. Check your internet connection and refresh.');
      return;
    }
    hide('auth-loading');
    show('signin-btn');
    _setupTokenClient();
  } catch (e) {
    _showError('Google setup error: ' + e.message);
  }
}

function _setupTokenClient() {
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: CALENDAR_SCOPE,
    callback: resp => {
      if (resp.error) {
        _showError('Google sign-in failed: ' + resp.error + '. Check the Client ID and its authorized origins.');
        return;
      }
      _accessToken = resp.access_token;
      hide('signin-btn');
      show('user-info');
      $('user-display').textContent = 'Signed in to Google';
      if (_pendingAdd) { _pendingAdd = false; _handleAddAll(); }
    },
  });
}

// ── Auth ──────────────────────────────────────────────────────────────────────
function _requestAuth() {
  if (!tokenClient) { _showError('Google sign-in is still loading. Try again in a moment.'); return; }
  tokenClient.requestAccessToken({ prompt: _accessToken ? '' : 'consent' });
}

function _handleSignOut() {
  if (_accessToken) {
    google.accounts.oauth2.revoke(_accessToken, () => {});
    _accessToken = null;
  }
  hide('user-info');
  show('signin-btn');
}

function _isSignedIn() {
  return _accessToken !== null;
}

// ── Parse (live, as you paste) ───────────────────────────────────────────────
function _runParse() {
  const text = $('schedule-textarea').value.trim();
  const status = $('parse-status');
  status.classList.remove('warn');
  hide('result');

  const { events, skipped } = text ? parseScheduleText(text, currentYear) : { events: [], skipped: 0 };
  // An id is the section as pasted, so edits and left-out classes stick
  // through a year change or a re-paste of the same schedule.
  for (const ev of events) { ev.id = _key(ev); Object.assign(ev, edits.get(ev.id)); }
  parsedEvents = events;

  if (!text) {
    status.textContent = 'Your week fills in as soon as you paste.';
  } else if (!events.length) {
    status.textContent = 'No classes found. Copy the whole table again, including the header row.';
    status.classList.add('warn');
  } else {
    status.textContent = `${_plural(events.length, 'class section')} found` +
      (skipped ? `. ${_plural(skipped, 'row')} without a time or date left out.` : '.');
  }

  courseInfo = events.length ? null : {};   // titles and credits arrive a moment later
  const ask = ++_infoAsk;
  _setTerm(events);
  _renderWeek(true);
  _renderDaysOff();
  _updateSummary();
  if (events.length) prefetchBuildings(events, () => _renderWeek(false));

  if (events.length) fetchCourseInfo(events, termCode(termStart)).then(info => {
    if (ask !== _infoAsk) return;   // a newer paste or year change won
    courseInfo = info;
    _renderWeek(false);
    _updateSummary();
  });
}

// Names the calendar after the term and pre-fills its no-class dates.
function _setTerm(events) {
  if (!events.length) {
    calendarName = ''; termStart = termEnd = null;
    daysOff = new Map();
    return;
  }
  const ranges = events.map(eventDates);
  termStart    = new Date(Math.min(...ranges.map(r => r.start)));
  termEnd      = new Date(Math.max(...ranges.map(r => r.end)));
  calendarName = termName(termStart);
  const s = _ymd(termStart), e = _ymd(termEnd);
  daysOff = new Map(Object.entries(purdueNoClassNames(termStart, termEnd)).filter(([d]) => d >= s && d <= e));
}

function _updateSummary() {
  const n = _active().length;
  $('tb-term').textContent  = calendarName ? calendarName.replace(/^Purdue /, '') : 'Not read yet';
  $('tb-count').textContent = parsedEvents.length && n !== parsedEvents.length
    ? `${n} of ${parsedEvents.length}` : String(n);
  $('tb-start').textContent = termStart
    ? termStart.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'None';
  _renderLegend();
  if (calendarName) $('dest-note').textContent = `Classes go into a new calendar called "${calendarName}".`;
  $('add-calendar-btn').disabled = !n;
  $('ics-btn').disabled = !n;
}

// ── The week grid ─────────────────────────────────────────────────────────────
const DAY_LABEL = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' };
const DAY_ORDER = ['M', 'T', 'W', 'R', 'F', 'S', 'U'];
// One highlighter per course, so a lecture and its lab match.
const HIGHLIGHTERS = ['yellow', 'pink', 'blue', 'orange', 'lavender', 'lime'];
const _mins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

function _renderWeek(animate) {
  const evs  = parsedEvents;
  const days = DAY_ORDER.filter(d => 'MTWRF'.includes(d) || evs.some(ev => ev.days.includes(d)));
  const from = evs.length ? Math.min(8, Math.floor(Math.min(...evs.map(ev => _mins(ev.startTime))) / 60)) : 8;
  const to   = evs.length ? Math.max(17, Math.ceil(Math.max(...evs.map(ev => _mins(ev.endTime))) / 60)) : 17;
  const span = (to - from) * 60;

  const week = $('week');
  week.style.setProperty('--days', days.length);
  week.style.setProperty('--hours', to - from);
  week.classList.toggle('drawn', !!animate && evs.length > 0);
  $('week-empty').classList.toggle('hidden', evs.length > 0);

  setHTML('week-head', '<div></div>' + days.map(d => `<div>${DAY_LABEL[d]}</div>`).join(''));

  const hours = [];
  for (let h = from; h < to; h++) {
    hours.push(`<span style="top:${((h - from) / (to - from)) * 100}%">${_to12(`${h}:00`).replace(':00', '')}</span>`);
  }

  const courses = [...new Set(evs.map(ev => `${ev.subject} ${ev.course}`))];
  const hl = ev => HIGHLIGHTERS[courses.indexOf(`${ev.subject} ${ev.course}`) % HIGHLIGHTERS.length];

  let order = 0;
  const cols = days.map(d => {
    // Side-by-side lanes when two sections overlap on the same day.
    const todays = evs.filter(ev => ev.days.includes(d)).sort((a, b) => _mins(a.startTime) - _mins(b.startTime));
    // Lanes are counted per cluster of overlapping sections, so one clash
    // doesn't narrow every class that day.
    const placed = [];
    let laneEnds = [], cluster = [], clusterEnd = -1;
    const flush = () => { cluster.forEach(p => { p.lanes = laneEnds.length; }); laneEnds = []; cluster = []; };
    for (const ev of todays) {
      if (_mins(ev.startTime) >= clusterEnd) flush();
      let lane = laneEnds.findIndex(end => end <= _mins(ev.startTime));
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = _mins(ev.endTime);
      clusterEnd = Math.max(clusterEnd, _mins(ev.endTime));
      const p = { ev, lane, lanes: 1 };
      cluster.push(p); placed.push(p);
    }
    flush();

    const blocks = placed.map(({ ev, lane, lanes }) => {
      const key   = ev.id;
      const off   = excluded.has(key);
      const top   = ((_mins(ev.startTime) - from * 60) / span) * 100;
      const h     = ((_mins(ev.endTime) - _mins(ev.startTime)) / span) * 100;
      const type  = TYPE_NAMES[ev.type] || ev.type || '';
      const time  = `${_to12(ev.startTime)}–${_to12(ev.endTime)}`;
      const short = `${_to12(ev.startTime).slice(0, -3)}–${_to12(ev.endTime).slice(0, -3)}`; // hour gutter carries AM/PM
      const bld   = cachedBuilding(ev.room?.split(' ')[0]);
      const info  = courseInfo?.[`${ev.subject} ${ev.course}`];
      const label = `${ev.subject} ${ev.course}${info ? ` ${info.title}` : ''} ${type}, ${DAY_LABEL[d]} ${time}${ev.room ? ', ' + ev.room : ''}. ` +
                    (ev.instructor ? `${ev.instructor}. ` : '') +
                    (off ? 'Left out. Click to edit or add it back.' : 'Click to edit or leave it out.');
      return `<button type="button" class="block hl-${hl(ev)}" data-key="${esc(key)}" aria-pressed="${off}"
        title="${esc(label + (bld ? '\n' + bld.name : ''))}" aria-label="${esc(label)}"
        style="top:${top}%;height:${h}%;left:${(lane / lanes) * 100}%;width:calc(${100 / lanes}% - 6px);--i:${order++}">
        <b>${esc(ev.subject)} ${esc(ev.course)}</b>
        <span>${esc(type)}</span>
        <span>${esc(short)}</span>
        <span>${esc(ev.room || 'Room TBA')}</span>
      </button>`;
    }).join('');
    return `<div class="day">${blocks}</div>`;
  });

  setHTML('week-body', `<div class="hours">${hours.join('')}</div>` + cols.join(''));
}

// ── Class editor ─────────────────────────────────────────────────────────────
let _editing = null;   // the event open in the editor
let _edAsk   = 0;      // newest section lookup

function _wireEditor() {
  setHTML('bld-list', Object.entries(PURDUE_BUILDINGS)
    .map(([code, b]) => `<option value="${esc(code)}">${esc(b.name)}</option>`).join(''));
  setHTML('ed-days', 'MTWRFS'.split('').map(d =>
    `<label><input type="checkbox" value="${d}"><span>${DAY_LABEL[d]}</span></label>`).join(''));

  $('ed-bld').addEventListener('input', _showBuildingName);
  $('ed-section').addEventListener('change', e => {
    const sec = $('ed-section')._sections?.[e.target.value];
    if (sec) _fillEditor(sec);
  });
  $('ed-undo').addEventListener('click', () => {
    edits.delete(_editing.id);
    $('editor').close('reset');
    _runParse();
  });
  $('editor').addEventListener('close', () => {
    if ($('editor').returnValue === 'save') _saveEditor();
    _editing = null;
  });
  // Check before the dialog closes, so a bad time keeps it open.
  $('ed-form').addEventListener('submit', e => {
    if (e.submitter?.value !== 'save') return;
    const msg = _editorProblem();
    $('ed-error').textContent = msg;
    $('ed-error').classList.toggle('hidden', !msg);
    if (msg) e.preventDefault();
  });
}

function _openEditor(id) {
  const ev = parsedEvents.find(e => e.id === id);
  if (!ev) return;
  _editing = ev;
  const type = TYPE_NAMES[ev.type] || ev.type || '';
  const info = courseInfo?.[`${ev.subject} ${ev.course}`];
  $('ed-title').textContent = `${ev.subject} ${ev.course} ${type}`.trim();
  $('ed-sub').textContent   = [info?.title, ev.crn && `CRN ${ev.crn}`].filter(Boolean).join(', ');
  _fillEditor(ev);
  $('ed-off').checked = excluded.has(ev.id);
  $('ed-error').classList.add('hidden');
  $('ed-undo').classList.toggle('hidden', !edits.has(ev.id));
  _loadSections(ev);
  $('editor').returnValue = '';   // Esc keeps the last value in some browsers
  $('editor').showModal();
}

function _fillEditor(v) {
  $('ed-days').querySelectorAll('input').forEach(i => { i.checked = v.days.includes(i.value); });
  $('ed-start').value = v.startTime;
  $('ed-end').value   = v.endTime;
  const [code, ...num] = (v.room || '').split(' ');
  $('ed-bld').value  = code || '';
  $('ed-room').value = num.join(' ');
  $('ed-prof').value = v.instructor || '';
  _showBuildingName();
}

function _showBuildingName() {
  const b = cachedBuilding($('ed-bld').value.trim());
  $('ed-bld-name').textContent = b ? b.name : '';
}

// Purdue's listing for this course: a picker that fills the whole form, and
// instructor suggestions. The pasted CRN is picked when it's listed.
async function _loadSections(ev) {
  const sel = $('ed-section'), note = $('ed-section-note');
  const ask = ++_edAsk;
  sel.disabled = true;
  setHTML('ed-section', '<option>Looking up sections</option>');
  note.textContent = '';
  const term = termStart && termCode(termStart);
  const all  = term ? await fetchSections(ev.subject, ev.course, term) : [];
  if (ask !== _edAsk || _editing !== ev) return;

  const type = TYPE_NAMES[ev.type] || ev.type;
  const same = all.filter(s => !type || s.type === type);
  const list = (same.length ? same : all)
    .sort((a, b) => a.days.join('').localeCompare(b.days.join('')) || a.startTime.localeCompare(b.startTime));
  sel._sections = list;
  setHTML('prof-list', [...new Set(all.flatMap(s => s.instructor.split(', ')).filter(Boolean))].sort()
    .map(n => `<option value="${esc(n)}"></option>`).join(''));

  if (!list.length) {
    setHTML('ed-section', '<option>No listing found</option>');
    note.textContent = 'Purdue.io has no sections for this course and term. You can still edit everything below.';
    return;
  }
  const crn  = String(ev.crn || '').split('-')[0];
  const mine = list.findIndex(s => s.crn === crn);
  setHTML('ed-section', `<option value="">Pick a section (${list.length})</option>` + list.map((s, i) =>
    `<option value="${i}"${i === mine ? ' selected' : ''}>${esc(
      `${s.days.join('')} ${_to12(s.startTime)}–${_to12(s.endTime)}, ${s.room || 'room TBA'}${s.instructor ? ', ' + s.instructor : ''} (CRN ${s.crn})`)}</option>`).join(''));
  sel.disabled = false;
  if (mine >= 0) {
    note.textContent = `Your CRN is listed${list[mine].instructor ? `, taught by ${list[mine].instructor}` : ''}.`;
    if (!$('ed-prof').value && list[mine].instructor) $('ed-prof').value = list[mine].instructor;
  }
}

function _editorValues() {
  return {
    days: [...$('ed-days').querySelectorAll('input:checked')].map(i => i.value),
    startTime: $('ed-start').value,
    endTime: $('ed-end').value,
    room: [$('ed-bld').value.trim().toUpperCase(), $('ed-room').value.trim()].filter(Boolean).join(' '),
    instructor: $('ed-prof').value.trim(),
  };
}

function _editorProblem() {
  const v = _editorValues();
  if (!v.days.length) return 'Pick at least one day.';
  if (!v.startTime || !v.endTime) return 'Set a start and end time.';
  if (v.endTime <= v.startTime) return 'The class has to end after it starts.';
  return '';
}

function _saveEditor() {
  const ev = _editing, v = _editorValues();
  const changed = Object.keys(v).some(k => String(v[k]) !== String(ev[k]));
  if (changed) {
    edits.set(ev.id, { ...edits.get(ev.id), ...v });
    Object.assign(ev, v);
  }
  $('ed-off').checked ? excluded.add(ev.id) : excluded.delete(ev.id);
  _renderWeek(false);
  _updateSummary();
  if (changed) prefetchBuildings([ev], () => _renderWeek(false));
}

// One-day stamps get a short name so they fit a single cell, even on a phone.
const SHORT_STAMP = { 'MLK Day': 'MLK', 'Day off': 'Off', 'Labor Day': 'Labor', 'Memorial Day': 'Memorial', 'Independence Day': 'July 4' };

// ── Course legend + BoilerClasses ────────────────────────────────────────────
function _renderLegend() {
  const active = _active();
  $('legend-wrap').classList.toggle('hidden', !parsedEvents.length);
  const courses = [...new Map(parsedEvents.map(ev => [`${ev.subject} ${ev.course}`, ev])).keys()];
  setHTML('legend', courses.map((c, i) => {
    const info = courseInfo?.[c];
    const on   = active.some(ev => `${ev.subject} ${ev.course}` === c);
    const kinds = [...new Set(parsedEvents.filter(ev => `${ev.subject} ${ev.course}` === c).map(ev => TYPE_NAMES[ev.type] || ev.type).filter(Boolean))];
    return `<li class="hl-${HIGHLIGHTERS[i % HIGHLIGHTERS.length]}${on ? '' : ' off'}">
      <span class="sw"></span>
      <b>${esc(c)}</b>
      <span class="ttl">${info ? esc(info.title) : esc(kinds.join(', '))}</span>
      <span class="cr">${info?.credits != null ? `${+info.credits} cr` : ''}</span>
    </li>`;
  }).join(''));

  const credits = courses.filter(c => active.some(ev => `${ev.subject} ${ev.course}` === c))
    .reduce((sum, c) => sum + (courseInfo?.[c]?.credits || 0), 0);
  $('tb-credits').textContent = courseInfo === null ? 'Looking up'
    : credits ? String(+credits.toFixed(1)) : (parsedEvents.length ? 'Unknown' : '0');

  const link = active.length && termStart ? boilerClassesLink(active, termCode(termStart)) : null;
  $('bc-link').classList.toggle('hidden', !link);
  $('bc-note').classList.toggle('hidden', !link);
  if (link) $('bc-link').href = link;
}

// ── Semester calendar: one row per week, Mon–Fri across. Days off are stamped
// with their break's name; click any day to add or remove it. ──────────────
// ponytail: weekdays only; add Sat/Sun columns if weekend sections ever matter.
function _renderDaysOff() {
  const cal = $('termcal');
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  let html = '<span></span>' + DOW.map(d => `<span class="tc-dow">${d}</span>`).join('');

  if (!termStart) {
    // Placeholder: 16 empty weeks so the shape is there before a paste.
    for (let w = 0; w < 16; w++) html += `<span class="tc-wk">${w + 1}</span>` + '<span class="tc-day tc-blank"></span>'.repeat(5);
    cal.innerHTML = html;
    cal.style.gridTemplateRows = `auto repeat(16, 30px)`;
    hide('daysoff-reset');
    return;
  }

  const monday = _addDays(termStart, -((termStart.getDay() + 6) % 7));
  const weeks  = Math.ceil((termEnd - monday + 864e5) / (7 * 864e5));
  const s = _ymd(termStart), e = _ymd(termEnd);
  const stamps = [];
  let prevMonth = -1;

  for (let w = 0; w < weeks; w++) {
    html += `<span class="tc-wk" style="grid-row:${w + 2}">${w + 1}</span>`;
    let run = null;
    for (let i = 0; i < 5; i++) {
      const date = _addDays(monday, w * 7 + i), ymd = _ymd(date);
      const inTerm = ymd >= s && ymd <= e;
      const name = daysOff.get(ymd);
      // Month name on the first day shown and on each 1st-of-month row.
      const showMonth = inTerm && date.getMonth() !== prevMonth;
      if (showMonth) prevMonth = date.getMonth();
      const num = showMonth ? `${date.toLocaleDateString('en-US', { month: 'short' })} ${date.getDate()}` : date.getDate();
      const label = `${date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}: ` +
        (!inTerm ? 'outside the term' : name ? `no class (${name}). Click to make it a class day.` : 'class day. Click to mark it as a day off.');
      html += `<button type="button" class="tc-day${name && inTerm ? ' off' : ''}${showMonth ? ' month' : ''}"
        style="grid-row:${w + 2};grid-column:${i + 2}" data-date="${ymd}" aria-pressed="${!!name}" aria-label="${esc(label)}" title="${esc(label)}"${inTerm ? '' : ' disabled'}>${num}</button>`;

      // Group consecutive days off with the same name into one stamp per week row.
      if (name && inTerm && run && run.name === name && run.end === i - 1) run.end = i;
      else if (name && inTerm) stamps.push(run = { name, row: w + 2, start: i, end: i });
      else run = null;
    }
  }

  // Stamps sit on top of their days in the same grid cells; clicks pass through.
  html += stamps.map(st =>
    `<span class="tc-stamp${st.end > st.start ? '' : ' one'}" aria-hidden="true"
      style="grid-row:${st.row};grid-column:${st.start + 2} / ${st.end + 3}">${esc(st.end > st.start ? st.name : (SHORT_STAMP[st.name] || st.name))}</span>`).join('');

  cal.innerHTML = html;
  // Rows with a stamp grow so the stamp sits under the dates instead of over them.
  const stamped = new Set(stamps.map(st => st.row));
  cal.style.gridTemplateRows = 'auto ' + Array.from({ length: weeks }, (_, w) => stamped.has(w + 2) ? '50px' : '30px').join(' ');

  const weekday = d => { const g = new Date(d + 'T00:00').getDay(); return g > 0 && g < 6; };
  const off = _noClassDates().filter(d => d >= s && d <= e && weekday(d));
  const names = [...new Set(off.map(d => daysOff.get(d)))];
  $('daysoff-note').textContent = off.length
    ? `${_plural(off.length, 'day')} off: ${names.join(', ')}. Click any day to add or remove it.`
    : 'No days off in this term. Click any day to mark one.';
  const def = Object.keys(purdueNoClassNames(termStart, termEnd)).filter(d => d >= s && d <= e && weekday(d)).sort().join();
  $('daysoff-reset').classList.toggle('hidden', def === off.join());
}

const _fmt    = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const _plural = (n, w) => `${n} ${w}${n === 1 ? '' : (w.endsWith('s') ? 'es' : 's')}`;

function _to12(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

// ── Add to Calendar ───────────────────────────────────────────────────────────
async function _handleAddAll() {
  if (!_isSignedIn()) {
    _pendingAdd = true;
    _requestAuth();
    $('sign-in-note').textContent = 'Sign in with Google in the pop-up. Your classes are added as soon as you allow access.';
    show('sign-in-note');
    return;
  }
  hide('sign-in-note');
  await _addEvents();
}

async function _addEvents() {
  const list = _active();
  const total = list.length;
  let success = 0, failed = 0;
  const failLog = [];
  const noClass = _noClassDates();

  hide('result');
  show('progress');
  $('add-calendar-btn').disabled = $('ics-btn').disabled = true;

  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    const label = `${ev.subject} ${ev.course}${ev.type ? ' (' + ev.type + ')' : ''}`;
    _updateProgress(i, total, `Adding ${label}`);

    try {
      await calendarCreateEvent(ev, _accessToken, calendarName, noClass);
      success++;
    } catch (err) {
      failed++;
      const msg = err?.result?.error?.message || err?.message || 'Unknown error';
      failLog.push({ label, msg });
    }

    if (i < list.length - 1) await _sleep(250);
  }

  hide('progress');
  _updateSummary();
  _showDone(success, failed, failLog);
}

function _updateProgress(done, total, status) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  $('progress-fill').style.width = pct + '%';
  $('progress-text').textContent = `${done} of ${total}. ${status}`;
}

function _showDone(success, failed, failLog) {
  show('result');
  show('open-gcal');
  $('done-message').textContent =
    `Added ${_plural(success, 'class')} to "${calendarName}" in Google Calendar` +
    (failed ? `. ${failed} could not be added.` : '. Boiler Up!');

  if (failLog.length) {
    const items = failLog.map(f => `<li><strong>${esc(f.label)}</strong>: ${esc(f.msg)}</li>`).join('');
    setHTML('done-details', `<ul>${items}</ul>`);
  } else {
    setHTML('done-details', '');
  }
}

// ── Misc ──────────────────────────────────────────────────────────────────────
function _showError(msg) {
  const el = $('error-toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('hidden'), 7000);
}

// Builds one .ics file for Outlook, Apple Calendar, etc. and downloads it.
async function _handleDownloadICS() {
  const noClass = _noClassDates();
  const resources = await Promise.all(_active().map(ev => buildEventResource(ev, noClass)));
  const blob = new Blob([buildICS(resources, calendarName)], { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = calendarName.replace(/\s+/g, '-') + '.ics';
  a.click();
  URL.revokeObjectURL(a.href);
  show('result');
  hide('open-gcal');
  $('done-message').textContent = `Downloaded ${a.download} with ${_plural(resources.length, 'class')}. Import it into Outlook or Apple Calendar as a new calendar.`;
  setHTML('done-details', '');
}

function _noClassDates() {
  return [...daysOff.keys()].sort();
}

function _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function _buildYearOptions() {
  const sel = $('year-select');
  sel.innerHTML = '';
  for (let y = currentYear - 1; y <= currentYear + 2; y++) {
    const opt = document.createElement('option');
    opt.value = y;
    opt.textContent = y;
    if (y === currentYear) opt.selected = true;
    sel.appendChild(opt);
  }
}
