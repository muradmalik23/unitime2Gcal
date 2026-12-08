'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
let parsedEvents  = [];
const excluded    = new Set();     // keys of classes the user clicked off (survive re-parse)
// From November on, people are pasting next spring's schedule.
let currentYear   = new Date().getFullYear() + (new Date().getMonth() >= 10 ? 1 : 0);
let clientId      = window.CLIENT_ID;
let calendarName  = '';
let termStart     = null;
let termEnd       = null;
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
const _active = () => parsedEvents.filter(ev => !excluded.has(_key(ev)));

// ── Boot ──────────────────────────────────────────────────────────────────────
// Called by index.html after all scripts have loaded
async function appInit() {
  _buildYearOptions();
  _renderWeek();
  _renderStrip();

  // Wiring first: the .ics download works without Google.
  let t;
  $('schedule-textarea').addEventListener('input', () => { clearTimeout(t); t = setTimeout(_runParse, 150); });
  $('year-select').addEventListener('change', e => { currentYear = parseInt(e.target.value); _runParse(); });
  $('noclass-input').addEventListener('input', _renderStrip);
  $('add-calendar-btn').addEventListener('click', _handleAddAll);
  $('ics-btn').addEventListener('click', _handleDownloadICS);
  $('signin-btn').addEventListener('click', _requestAuth);
  $('signout-btn').addEventListener('click', _handleSignOut);
  $('week-body').addEventListener('click', e => {
    const b = e.target.closest('.block');
    if (!b) return;
    excluded.has(b.dataset.key) ? excluded.delete(b.dataset.key) : excluded.add(b.dataset.key);
    _renderWeek(false);
    _updateSummary();
  });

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

  _setTerm(events);
  _renderWeek(true);
  _renderStrip();
  _updateSummary();
  if (events.length) prefetchBuildings(events, () => _renderWeek(false));
}

// Names the calendar after the term and pre-fills its no-class dates.
function _setTerm(events) {
  if (!events.length) {
    calendarName = ''; termStart = termEnd = null;
    $('noclass-input').value = '';
    return;
  }
  const ranges = events.map(eventDates);
  termStart    = new Date(Math.min(...ranges.map(r => r.start)));
  termEnd      = new Date(Math.max(...ranges.map(r => r.end)));
  calendarName = termName(termStart);
  const s = _ymd(termStart), e = _ymd(termEnd);
  $('noclass-input').value = purdueNoClassDates(termStart, termEnd).filter(d => d >= s && d <= e).join(', ');
}

function _updateSummary() {
  const n = _active().length;
  $('tb-term').textContent  = calendarName ? calendarName.replace(/^Purdue /, '') : 'Not read yet';
  $('tb-count').textContent = parsedEvents.length && n !== parsedEvents.length
    ? `${n} of ${parsedEvents.length}` : String(n);
  $('tb-start').textContent = termStart
    ? termStart.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'None';
  if (calendarName) $('dest-note').textContent = `Classes go into a new calendar called "${calendarName}".`;
  $('add-calendar-btn').disabled = !n;
  $('ics-btn').disabled = !n;
}

// ── The week grid ─────────────────────────────────────────────────────────────
const DAY_LABEL = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' };
const DAY_ORDER = ['M', 'T', 'W', 'R', 'F', 'S', 'U'];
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
      const key   = _key(ev);
      const off   = excluded.has(key);
      const top   = ((_mins(ev.startTime) - from * 60) / span) * 100;
      const h     = ((_mins(ev.endTime) - _mins(ev.startTime)) / span) * 100;
      const type  = TYPE_NAMES[ev.type] || ev.type || '';
      const time  = `${_to12(ev.startTime)}–${_to12(ev.endTime)}`;
      const short = `${_to12(ev.startTime).slice(0, -3)}–${_to12(ev.endTime).slice(0, -3)}`; // hour gutter carries AM/PM
      const bld   = cachedBuilding(ev.room?.split(' ')[0]);
      const label = `${ev.subject} ${ev.course} ${type}, ${DAY_LABEL[d]} ${time}${ev.room ? ', ' + ev.room : ''}. ` +
                    (off ? 'Left out. Click to add it back.' : 'Click to leave it out.');
      return `<button type="button" class="block" data-key="${esc(key)}" aria-pressed="${off}"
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

// ── Term strip: one box per week, shaded where a weekday has no class ──────
function _renderStrip() {
  const strip = $('strip');
  if (!termStart) {
    strip.classList.add('empty');
    strip.style.setProperty('--weeks', 16);
    strip.innerHTML = Array.from({ length: 16 }, (_, i) => `<div class="wk"><span class="days">${'<i></i>'.repeat(5)}</span>${i + 1}</div>`).join('');
    $('strip-caption').textContent = 'Each box is one week of the term, split into Mon–Fri. Striped days are breaks or holidays.';
    return;
  }
  strip.classList.remove('empty');
  const off    = new Set(_noClassDates());
  const monday = _addDays(termStart, -((termStart.getDay() + 6) % 7));
  const weeks  = Math.ceil((termEnd - monday + 864e5) / (7 * 864e5));
  strip.style.setProperty('--weeks', weeks);

  const cells = [];
  let breakWeeks = 0;
  for (let w = 0; w < weeks; w++) {
    const week = [0, 1, 2, 3, 4].map(i => _ymd(_addDays(monday, w * 7 + i)));
    const days = week.filter(d => off.has(d));
    if (days.length) breakWeeks++;
    const label = `Week ${w + 1}, starting ${_fmt(_addDays(monday, w * 7))}` +
      (days.length ? `. No class: ${days.map(d => new Date(d + 'T00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })).join(', ')}` : '');
    cells.push(`<div class="wk${days.length ? ' off' : ''}" title="${esc(label)}" aria-label="${esc(label)}"><span class="days">${week.map(d => `<i${off.has(d) ? ' class="x"' : ''}></i>`).join('')}</span>${w + 1}</div>`);
  }
  strip.innerHTML = cells.join('');
  $('strip-caption').textContent =
    `${_plural(weeks, 'week')}, ${_fmt(termStart)} to ${_fmt(termEnd)}. ` +
    (breakWeeks ? `Striped days are breaks or holidays; the exact dates are in step 3.` : 'No breaks fall in this term.');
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
    (failed ? `. ${failed} could not be added.` : '.');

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
  return $('noclass-input').value.split(/[\s,]+/).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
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
