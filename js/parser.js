'use strict';

//save me from regex hell:

// Parse a 12-hour time string like "8:40a" or "10:50a" → "08:40"
function parseTime(str) {
  if (!str) return null;
  const m = str.trim().match(/^(\d+):(\d+)\s*(a|p)m?$/i);
  if (!m) return null;
  let h = parseInt(m[1]);
  const min = parseInt(m[2]);
  const ap = m[3].toLowerCase();
  if (ap === 'a' && h === 12) h = 0;
  if (ap === 'p' && h !== 12) h += 12;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// Parse "05/20 - 07/11" → { startMonth, startDay, endMonth, endDay }
function parseDateRange(str) {
  if (!str) return null;
  const m = str.trim().match(/(\d{1,2})\/(\d{1,2})\s*[-–]\s*(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  return {
    startMonth: parseInt(m[1]), startDay: parseInt(m[2]),
    endMonth:   parseInt(m[3]), endDay:   parseInt(m[4]),
  };
}

// Parse day string like "TWRF" → ['T','W','R','F']
function parseDays(str) {
  if (!str) return [];
  return str.trim().toUpperCase().split('').filter(c => DAY_TO_RRULE[c]);
}

// ── Main entry point ──────────────────────────────────────────────────────────
function parseScheduleText(text, year) {
  const lines = text.trim().split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { events: [], skipped: 0 };

  // Detect delimiter
  const delim = lines[0].includes('\t') ? '\t' : ',';
  const rows = lines.map(l => splitRow(l, delim));

  // Find header row (search first 6 rows)
  let headerIdx = -1;
  let colMap = {};
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const hdr = detectHeader(rows[i]);
    if (hdr) { headerIdx = i; colMap = hdr; break; }
  }

  const dataRows  = headerIdx >= 0 ? rows.slice(headerIdx + 1) : rows;
  const dataLines = headerIdx >= 0 ? lines.slice(headerIdx + 1) : lines;

  // Fall back to positional guessing if no header was found
  if (!Object.keys(colMap).length) {
    colMap = guessColumns(dataRows);
  }

  const events = [];
  let skipped = 0;
  let lastSubject = '';
  let lastCourse = '';

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    // Skip clearly empty rows
    if (row.every(c => !c.trim())) continue;

    const raw = k => (getCol(row, colMap, k) || '').trim();

    const subject = raw('subject') || lastSubject;
    const course  = raw('course')  || lastCourse;
    const type       = raw('type');
    const crn        = raw('crn');
    const daysStr    = raw('days');
    const startStr   = raw('start');
    const endStr     = raw('end');
    const dateStr    = raw('date');
    // myPurdue's copy-paste wraps the Room cell onto its own line, so it's
    // usually blank here; fall back to the plain-English summary line
    // ("SUBJ CRSE Type CRN-Sec: Day(s) from H MM AM to H MM PM ROOM") below it.
    const room       = raw('room') || findRoomFromSummary(dataLines, i, crn);
    const instructor = raw('instructor');
    const credit     = raw('credit');

    if (raw('subject')) lastSubject = subject;
    if (raw('course'))  lastCourse  = course;

    if (!subject && !course) { skipped++; continue; }

    const days      = parseDays(daysStr);
    const startTime = parseTime(startStr);
    const endTime   = parseTime(endStr);
    const dateRange = parseDateRange(dateStr);

    if (!days.length || !startTime || !endTime || !dateRange) {
      skipped++;
      continue;
    }

    events.push({ subject, course, type, crn, days, startTime, endTime, dateRange, room, instructor, credit, year });
  }

  return { events, skipped };
}

// Looks ahead for the plain-English summary line myPurdue prints per section
// and pulls the room off the end of it, keyed by CRN-Section.
function findRoomFromSummary(dataLines, startIdx, crn) {
  if (!crn) return '';
  const marker = crn + ':';
  for (let i = startIdx; i < Math.min(dataLines.length, startIdx + 20); i++) {
    if (!dataLines[i].includes(marker)) continue;
    const m = dataLines[i].match(/.*\b(?:AM|PM)\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  return '';
}

// ── Column detection ──────────────────────────────────────────────────────────
function detectHeader(row) {
  const lower = row.map(c => c.toLowerCase().trim());
  if (!lower.some(c => c === 'subject' || c === 'days' || c === 'course')) return null;

  const map = {};
  lower.forEach((c, i) => {
    if (c === 'subject')                    map.subject    = i;
    else if (c === 'course')                map.course     = i;
    else if (c === 'type')                  map.type       = i;
    else if (c.includes('crn') || c.includes('section')) map.crn = i;
    else if (c === 'days')                  map.days       = i;
    else if (c === 'start')                 map.start      = i;
    else if (c === 'end')                   map.end        = i;
    else if (c === 'date' || c === 'dates') map.date       = i;
    else if (c === 'room')                  map.room       = i;
    else if (c === 'instructor')            map.instructor = i;
    else if (c === 'credit' || c === 'credits' || c === 'cr') map.credit = i;
  });
  return map;
}

function guessColumns(rows) {
  // Find a sample data row to detect positions by content pattern
  const sample = rows.find(r => r.length >= 8 && r.some(c => /^\d+:\d+(a|p)/i.test(c.trim())));
  if (!sample) return {};

  // Locate Start time column (first cell matching HH:MMa/p pattern)
  const timeCol = sample.findIndex(c => /^\d+:\d+(a|p)/i.test(c.trim()));
  if (timeCol < 0) return {};

  // Standard Purdue layout:
  // [0] Subject, [1] Course, [2] Type, [3] CRN-Section, [4] Avail,
  // [timeCol-1] Days, [timeCol] Start, [timeCol+1] End, [timeCol+2] Date,
  // [timeCol+3] (button col), [timeCol+4] Room, [timeCol+5] Instructor
  return {
    subject:    0,
    course:     1,
    type:       2,
    crn:        3,
    days:       timeCol - 1,
    start:      timeCol,
    end:        timeCol + 1,
    date:       timeCol + 2,
    room:       timeCol + 4,
    instructor: timeCol + 5,
    credit:     -1, // last column
  };
}

function getCol(row, colMap, key) {
  const idx = colMap[key];
  if (idx === undefined) return '';
  if (idx === -1) return row[row.length - 1]; // last column sentinel
  return row[idx] || '';
}

// ── Delimiter handling ────────────────────────────────────────────────────────
function splitRow(line, delim) {
  if (delim !== ',') return line.split('\t');
  return parseCSVLine(line);
}

function parseCSVLine(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') { field += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (c === ',' && !inQuotes) {
      fields.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  fields.push(field);
  return fields;
}
