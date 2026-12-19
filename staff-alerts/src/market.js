// Market rate (40ft, USD) entered on the staff page by admins (2026-12-19).
// Before this, rates came in by mail (Excel) and were added to build/data/market_rate_40.json by hand.
// Now an admin types them in (or uploads the Excel, read in the browser) and the homepage
// fetches GET /api/mkt/public on load and lays these rows over its built-in market_rate_40 data:
// a row here replaces the built-in row with the same lane + date + carrier, so it shows at once.
//
// KV "mkt:rows" = {rows:[{routeId, label, terms, period, date, ft40, carrier?, pod?, note, source, by, at}], updatedAt}
//
// GET  /api/mkt/public            anyone (homepage, CORS)      -> {rows, updatedAt}
// GET  /api/mkt                   admins                       -> {rows, lanes, nav, base, latest}
// POST /api/mkt         {rows}    admins: add or replace       -> {saved, errors:[{i, error}]}
// POST /api/mkt/delete  {keys}    admins: remove rows by key   -> {removed}

import { cors } from './mbl.js';
import { rowKey, cleanRow, upsert } from './market-core.js';

const KEY = 'mkt:rows';
const MAX_ROWS = 3000;
const GT_ROUTE = 'cnsha_gtpqz';
const ROUTE_RE = /^[a-z]{5}_[a-z]{5}$/;

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
});

async function load(env) {
  return (await env.BOOKINGS.get(KEY, 'json')) || { rows: [], updatedAt: null };
}

async function getJson(env, name) {
  const res = await fetch(`${env.DATA_BASE}/${name}.json`, { cf: { cacheTtl: 300 } });
  if (!res.ok) throw new Error(`data ${name}: ${res.status}`);
  return res.json();
}

// Lanes a rate can be entered for: every schedule lane (route_meta) plus lanes that already have
// market rates on the homepage (e.g. Shanghai → Corinto). Label and terms come from the latest
// market rate row when there is one, so new figures continue the same line.
export async function marketLanes(env, out = {}) {
  const [meta, mkt, nav, gt] = await Promise.all([getJson(env, 'route_meta').catch(() => []), getJson(env, 'market_rate_40').catch(() => []),
    getJson(env, 'lane_nav').catch(() => null), getJson(env, 'freight_rate').catch(() => [])]);
  // Guatemala: one entry (Shanghai → Puerto Quetzal) feeding the homepage's Shanghai–Guatemala chart (freight_rate).
  const gtRows = gt.filter((r) => r && r.date).map((r) => ({ ...r, routeId: GT_ROUTE }));
  out.base = mkt.concat(gtRows);
  out.nav = Array.isArray(nav) ? nav : null;
  const lanes = {};
  for (const m of meta) if (ROUTE_RE.test(m.routeId || '')) lanes[m.routeId] = { routeId: m.routeId, label: m.label || m.routeId, terms: 'CY-CY', hasRate: false };
  for (const r of [...mkt].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (!ROUTE_RE.test(r.routeId || '')) continue;
    lanes[r.routeId] = { routeId: r.routeId, label: r.label || lanes[r.routeId]?.label || r.routeId, terms: r.terms || 'CY-CY', hasRate: true };
  }
  lanes[GT_ROUTE] = { routeId: GT_ROUTE, label: 'Shanghai → Puerto Quetzal (Guatemala)', terms: 'CY-CY', hasRate: gtRows.length > 0, plainNote: true };
  // Lanes on the homepage's tabs (lane_nav.json, written by build.py) that route_meta does not list.
  for (const n of out.nav || []) for (const g of n.groups || []) for (const it of g.items || []) {
    if (!ROUTE_RE.test(it.routeId || '') || lanes[it.routeId]) continue;
    const [pol, pod] = n.l1 === 'POD' ? [it.name, g.name] : [g.name, it.name];
    lanes[it.routeId] = { routeId: it.routeId, label: `${pol} → ${pod}`, terms: 'CY-CY', hasRate: false };
  }
  // Lanes with no rate yet take the terms of a lane to the same POD that has one (Caucedo = CY-DOOR).
  const podTerms = {};
  for (const l of Object.values(lanes)) if (l.hasRate) podTerms[l.routeId.slice(6)] ??= l.terms;
  for (const l of Object.values(lanes)) if (!l.hasRate && podTerms[l.routeId.slice(6)]) l.terms = podTerms[l.routeId.slice(6)];
  return lanes;
}

export async function handleMarket(request, env, url, { user, admin }) {
  if (url.pathname === '/api/mkt/public') {
    const c = cors(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });
    if (request.method !== 'GET') return json({ error: 'not found' }, 404, c);
    const d = await load(env);
    // Short cache: a saved rate shows on the homepage within a minute.
    return json({ rows: d.rows.map(({ by, at, ...r }) => r), updatedAt: d.updatedAt }, 200, { ...c, 'cache-control': 'public, max-age=60' });
  }
  if (!url.pathname.startsWith('/api/mkt')) return null;
  if (!user) return json({ error: 'login' }, 401);
  if (!admin) return json({ error: 'Admins only.' }, 403);

  if (url.pathname === '/api/mkt' && request.method === 'GET') {
    const extra = {};
    const [d, lanes] = await Promise.all([load(env), marketLanes(env, extra)]);
    // base: what the homepage shows without staff rows (latest built-in figure per lane + key -> rate),
    // so the page can show "current" next to each new figure.
    const base = {}, latest = {};
    for (const r of extra.base || []) {
      if (!r.routeId || !r.date) continue;
      base[rowKey(r)] = Number(r.ft40) || null;
      if (!latest[r.routeId] || latest[r.routeId].date <= r.date) latest[r.routeId] = { date: r.date, note: r.note || '', ft40: Number(r.ft40) || null, carrier: r.carrier || '' };
    }
    return json({ rows: d.rows, updatedAt: d.updatedAt, base, latest, nav: extra.nav, lanes: Object.values(lanes).sort((a, b) => a.label.localeCompare(b.label)) });
  }
  if (url.pathname === '/api/mkt' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const input = Array.isArray(body.rows) ? body.rows.slice(0, 1000) : [];
    if (!input.length) return json({ error: 'No rows to save.' }, 400);
    const lanes = await marketLanes(env);
    const good = [], errors = [];
    input.forEach((r, i) => {
      const [row, err] = cleanRow(r || {}, lanes, user);
      if (row) good.push(row); else errors.push({ i, error: err });
    });
    if (!good.length) return json({ error: errors[0]?.error || 'Nothing saved.', saved: 0, errors }, 400);
    const d = await load(env);
    const rows = upsert(d.rows, good);
    if (rows.length > MAX_ROWS) return json({ error: `Too many stored rates (${rows.length} > ${MAX_ROWS}). Delete old ones first.` }, 400);
    await env.BOOKINGS.put(KEY, JSON.stringify({ rows, updatedAt: new Date().toISOString() }));
    return json({ saved: good.length, errors, total: rows.length });
  }
  if (url.pathname === '/api/mkt/delete' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const keys = new Set((Array.isArray(body.keys) ? body.keys : []).map((k) => String(k)));
    const d = await load(env);
    const rows = d.rows.filter((r) => !keys.has(rowKey(r)));
    await env.BOOKINGS.put(KEY, JSON.stringify({ rows, updatedAt: new Date().toISOString() }));
    return json({ removed: d.rows.length - rows.length, total: rows.length });
  }
  return json({ error: 'not found' }, 404);
}
