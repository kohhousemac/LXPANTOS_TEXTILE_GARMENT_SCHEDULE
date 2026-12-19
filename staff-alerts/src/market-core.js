// Pure helpers for the staff-entered market rates (market.js); kept apart so node tests can load them.
const ROUTE_RE = /^[a-z]{5}_[a-z]{5}$/;
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

// ISO week number of a YYYY-MM-DD date (the weekly Asia rates are labelled "W45" etc.).
export function isoWeek(ymd) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - y0) / 864e5 + 1) / 7);
}

// Same key the homepage uses to lay staff rows over its built-in ones.
export const rowKey = (r) => `${r.routeId}|${r.date}|${String(r.carrier || '').toUpperCase()}`;

// Checks one submitted row against the known lanes; returns [row, null] or [null, error].
// period: "2026-12" (monthly, note "12월") or "2026-12-14" (a dated / weekly figure, note "W51").
export function cleanRow(input, lanes, by, now = new Date().toISOString()) {
  const routeId = clip(input.routeId, 11);
  const lane = lanes[routeId];
  if (!ROUTE_RE.test(routeId) || !lane) return [null, `Unknown lane: ${routeId || '(empty)'}`];
  const p = clip(input.period || input.date, 10);
  let period, date, note;
  let m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m && +m[2] >= 1 && +m[2] <= 12) { period = p; date = `${p}-01`; note = `${+m[2]}월`; }
  else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p)) && !Number.isNaN(Date.parse(p + 'T00:00:00Z'))
    && new Date(p + 'T00:00:00Z').toISOString().slice(0, 10) === p) { period = p; date = p; note = 'W' + isoWeek(p); }
  else return [null, `Period must be YYYY-MM or YYYY-MM-DD: ${p || '(empty)'}`];
  const year = +date.slice(0, 4);
  if (year < 2020 || year > 2100) return [null, `Period out of range: ${p}`];
  const ft40 = Math.round(Number(String(input.ft40 ?? '').replace(/[$,\s]/g, '')));
  if (!(ft40 > 0 && ft40 <= 100000)) return [null, `40ft rate must be a number between 1 and 100,000 USD: ${input.ft40 ?? '(empty)'}`];
  const row = { routeId, label: lane.label, terms: lane.terms || 'CY-CY', period, date, ft40 };
  const carrier = clip(input.carrier, 20).toUpperCase();
  if (carrier) row.carrier = carrier;
  const pod = clip(input.pod, 40);
  if (pod) row.pod = pod;
  row.note = clip(input.note, 30) || (lane.plainNote ? '' : note);   // Guatemala chart: no automatic 12월 / W51
  row.source = clip(input.source, 20) || 'staff';
  row.by = by;
  row.at = now;
  return [row, null];
}

// New rows replace stored ones with the same key; returns the merged list sorted by lane, date.
export function upsert(stored, fresh) {
  const map = new Map(stored.map((r) => [rowKey(r), r]));
  for (const r of fresh) map.set(rowKey(r), r);
  return [...map.values()].sort((a, b) => a.routeId.localeCompare(b.routeId) || a.date.localeCompare(b.date)
    || String(a.carrier || '').localeCompare(String(b.carrier || '')));
}
