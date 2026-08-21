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
