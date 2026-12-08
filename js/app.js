'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
let parsedEvents  = [];
// From November on, people are pasting next spring's schedule.
let currentYear   = new Date().getFullYear() + (new Date().getMonth() >= 10 ? 1 : 0);
let clientId      = window.CLIENT_ID;
let calendarName  = '';
let tokenClient   = null;
let _pendingAdd   = false;
let _accessToken  = null;

// ── DOM helpers ───────────────────────────────────────────────────────────────
const $       = id => document.getElementById(id);
const show    = id => $(id).classList.remove('hidden');
const hide    = id => $(id).classList.add('hidden');
const setHTML = (id, html) => { $(id).innerHTML = html; };

function showSection(id) {
  ['welcome', 'input-section', 'preview-section', 'progress-section', 'done-section']
    .forEach(s => (s === id ? show(s) : hide(s)));
}

// ── Boot ──────────────────────────────────────────────────────────────────────
// Called by index.html after all scripts have loaded
async function appInit() {
  _buildYearOptions();

  // Button wiring (before the Client ID check: .ics download works without Google)
  $('get-started-btn').addEventListener('click', _handleGetStarted);
  $('parse-btn').addEventListener('click', _handlePaste);
  $('back-btn').addEventListener('click', () => showSection('input-section'));
  $('add-calendar-btn').addEventListener('click', _handleAddAll);
  $('ics-btn').addEventListener('click', _handleDownloadICS);
  $('start-over-btn').addEventListener('click', _handleStartOver);
  $('signin-btn').addEventListener('click', _requestAuth);
  $('signout-btn').addEventListener('click', _handleSignOut);
  $('year-select').addEventListener('change', e => { currentYear = parseInt(e.target.value); });

  // Ensure CLIENT_ID is configured. Without it, only the .ics download is offered.
  if (!_hasClientId()) await _loadEnvClientId();
  clientId = window.CLIENT_ID;
  if (!_hasClientId()) {
    _showError('Google OAuth Client ID not configured, so only the .ics download is available. Set GOOGLE_CLIENT_ID in `.env` (see README).');
    hide('auth-loading');
    hide('signin-btn');
    hide('add-calendar-btn');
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
      _showError('Google library failed to load. Please check your internet connection and refresh.');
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
        _showError('Google sign-in failed: ' + resp.error + '. Double-check your Client ID and authorized origins.');
        return;
      }
      _accessToken = resp.access_token;
      hide('signin-btn');
      show('user-info');
      $('user-display').textContent = 'Connected to Google Calendar';
      if (_pendingAdd) { _pendingAdd = false; _handleAddAll(); }
    },
  });
}

// ── Setup ─────────────────────────────────────────────────────────────────────
function _handleGetStarted() {
  showSection('input-section');
}

// ── Auth ──────────────────────────────────────────────────────────────────────
function _requestAuth() {
  if (!tokenClient) { _showError('Google API not ready yet. Wait a moment and try again.'); return; }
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

// ── Parse ─────────────────────────────────────────────────────────────────────
function _handlePaste() {
  const text = $('schedule-textarea').value.trim();
  if (!text) { _showError('Please paste your schedule data first.'); return; }
  _runParse(text);
}

function _runParse(text) {
  currentYear = parseInt($('year-select').value);
  const { events, skipped } = parseScheduleText(text, currentYear);
  if (!events.length) {
    _showError('No valid class rows found. Try copying again including the header row.');
    return;
  }
  parsedEvents = events;
  _setTerm(events);
  _renderPreview(events, skipped);
  showSection('preview-section');
  prefetchBuildings(events, () => _renderPreview(parsedEvents, 0));
}

// Names the calendar after the term and pre-fills its no-class dates.
function _setTerm(events) {
  const ranges = events.map(eventDates);
  const start  = new Date(Math.min(...ranges.map(r => r.start)));
  const end    = new Date(Math.max(...ranges.map(r => r.end)));
  calendarName = termName(start);
  const s = _ymd(start), e = _ymd(end);
  $('calendar-name').textContent = calendarName;
  $('noclass-input').value = purdueNoClassDates(start, end).filter(d => d >= s && d <= e).join(', ');
}

// ── Preview ───────────────────────────────────────────────────────────────────
const DAY_LABEL = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' };

function _renderPreview(events, skipped) {
  $('event-count').textContent =
    `${events.length} class section${events.length !== 1 ? 's' : ''} ready to add` +
    (skipped ? ` · ${skipped} row${skipped > 1 ? 's' : ''} skipped (missing time/date)` : '');

  const rows = events.map((ev, i) => {
    const type   = TYPE_NAMES[ev.type] || ev.type || '—';
    const days   = ev.days.map(d => `<span class="day-pill" title="${DAY_LABEL[d] || d}">${(DAY_LABEL[d] || d).slice(0, 2)}</span>`).join('');
    const time   = `${_to12(ev.startTime)} – ${_to12(ev.endTime)}`;
    const dates  = `${ev.dateRange.startMonth}/${ev.dateRange.startDay} – ${ev.dateRange.endMonth}/${ev.dateRange.endDay}`;
    const code     = ev.room?.split(' ')[0]?.toUpperCase() || '';
    const bld      = cachedBuilding(code);
    const hasAddr  = !!(bld?.address);
    const hasName  = !!bld;
    const checkMark = hasAddr
      ? ' <span class="addr-check" title="Building address found">✓</span>'
      : hasName
        ? ' <span class="addr-check" title="Building name found via Purdue.io" style="opacity:.6">✓</span>'
        : '';
    const roomHTML = ev.room
      ? `${ev.room}${checkMark}`
      : '<em style="color:#999">TBA</em>';

    return `<tr>
      <td><strong>${ev.subject} ${ev.course}</strong></td>
      <td>${type}</td>
      <td class="nowrap">${days}</td>
      <td class="nowrap">${time}</td>
      <td class="nowrap">${dates}/${ev.year}</td>
      <td>${roomHTML}</td>
      <td><button class="remove-btn" data-idx="${i}" title="Remove">✕</button></td>
    </tr>`;
  }).join('');

  setHTML('events-tbody', rows);

  document.querySelectorAll('.remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      parsedEvents.splice(parseInt(btn.dataset.idx), 1);
      _renderPreview(parsedEvents, 0);
    });
  });
}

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
    $('sign-in-note').textContent = 'Signing in… events will be added automatically once authorized.';
    show('sign-in-note');
    return;
  }
  hide('sign-in-note');
  showSection('progress-section');
  await _addEvents();
}

async function _addEvents() {
  const total = parsedEvents.length;
  let success = 0, failed = 0;
  const failLog = [];
  const noClass = _noClassDates();

  for (let i = 0; i < parsedEvents.length; i++) {
    const ev = parsedEvents[i];
    const label = `${ev.subject} ${ev.course}${ev.type ? ' (' + ev.type + ')' : ''}`;
    _updateProgress(i, total, `Adding: ${label}…`);

    try {
      await calendarCreateEvent(ev, _accessToken, calendarName, noClass);
      success++;
    } catch (err) {
      failed++;
      const msg = err?.result?.error?.message || err?.message || 'Unknown error';
      failLog.push({ label, msg });
    }

    if (i < parsedEvents.length - 1) await _sleep(250);
  }

  _updateProgress(total, total, 'Complete');
  _showDone(success, failed, failLog);
}

function _updateProgress(done, total, status) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  $('progress-fill').style.width = pct + '%';
  $('progress-text').textContent = `${done} / ${total} — ${status}`;
}

function _showDone(success, failed, failLog) {
  showSection('done-section');
  $('done-message').textContent =
    `${success} event${success !== 1 ? 's' : ''} added to your "${calendarName}" Google Calendar` +
    (failed ? `, ${failed} failed.` : '.');

  if (failLog.length) {
    const items = failLog.map(f => `<li><strong>${f.label}</strong>: ${f.msg}</li>`).join('');
    setHTML('done-details', `<p>Errors:</p><ul>${items}</ul>`);
  } else {
    setHTML('done-details', '');
  }
}

// ── Misc ──────────────────────────────────────────────────────────────────────
function _handleStartOver() {
  parsedEvents = [];
  $('schedule-textarea').value = '';
  setHTML('done-details', '');
  showSection('input-section');
}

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
  const resources = await Promise.all(parsedEvents.map(ev => buildEventResource(ev, noClass)));
  const blob = new Blob([buildICS(resources, calendarName)], { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = calendarName.replace(/\s+/g, '-') + '.ics';
  a.click();
  URL.revokeObjectURL(a.href);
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
