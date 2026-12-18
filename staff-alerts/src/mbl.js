// MBL arrival tracking: requested from the homepage footer form, tracked once a
// day by a Claude scheduled task that reads the carrier's own tracking page and
// posts what it read back here. This Worker stores the requests in KV
// ("t:<id>", never in the public repo) and sends the daily report mail.
//
// Public (homepage, CORS):   POST /api/mbl              {mbl, carrier, email}
//                            GET  /api/mbl/carriers
//                            POST /api/mbl/stop         {mbl, email}  → mails a confirm link
// GET/POST /mbl/stop?k=…  confirm page (GET shows a button, POST stops / removes from Cc).
// Mails have no direct stop link (scanners opened it and stopped tracking).
// Tracker (x-tracker-token): GET  /api/mbl/queue
//                            GET  /api/mbl/uploads/pending, GET /api/mbl/uploads/<id>/file
//                            POST /api/mbl/uploads/<id>/process {rows, skipped} → registers, mails
// Staff page (signed in, worker.js): POST/GET /api/mbl/uploads  (Excel bulk upload, 2026-12-18)
//                            GET  /api/mbl/admin/list, POST /api/mbl/admin/cc-remove
//                            POST /api/mbl/<id>/report  {status, ...}

import { esc, sendMail } from './mail.js';

// Every carrier the schedule pages collect. Key = what the form sends.
export const CARRIERS = {
  KMTC: 'KMTC (고려해운)',
  SINOKOR: 'SINOKOR (장금상선)',
  'HEUNG-A': 'HEUNG-A (흥아라인)',
  NAMSUNG: 'NAMSUNG (남성해운)',
  PANOCEAN: 'PAN OCEAN (팬오션)',
  DONGJIN: 'DONGJIN (동진상선)',
  'SM LINE': 'SM LINE (SM상선)',
  HMM: 'HMM',
  SITC: 'SITC',
  EMC: 'EVERGREEN (EMC)',
  WHL: 'WAN HAI (WHL)',
  YML: 'YANG MING (YML)',
  GSL: 'GOLD STAR LINE (GSL)',
  CNC: 'CNC',
  'CMA CGM': 'CMA CGM',
  MSC: 'MSC',
  MSK: 'MAERSK (MSK)',
  ZIM: 'ZIM',
  HLC: 'HAPAG-LLOYD (HLC)',
  OOCL: 'OOCL',
};

const ACTIVE_LIMIT = 300;          // all active requests together
const PER_EMAIL_LIMIT = 30;        // active requests per person
const PER_IP_DAY = 20;             // new requests per IP per day
const MAX_CC = 5;                  // extra allowed-domain addresses in Cc
// Allowed mail domains (2026-12-09 user: LX Pantos + customers SAE-A, YAKJIN, SSTS, SHINWON, HANSAE)
const MAIL_RE = /^[a-z0-9._%+-]+@(lxpantos\.com|sae-a\.com|yakjin\.com|ssts\.co\.kr|shinwon\.com|hansae\.com)$/;
const MAIL_DOMAINS_TXT = '@lxpantos.com, @sae-a.com, @yakjin.com, @ssts.co.kr, @shinwon.com, @hansae.com';
const NOT_FOUND_STOP = 5;          // stop after this many daily "not found" in a row
const MAX_DAYS = 90;               // stop tracking after 90 days in any case
const KEEP_DONE_DAYS = 30;         // finished requests stay visible this long
const STOP_KEY_HOURS = 48;         // stop-request mail link lifetime

const RED = '#a50034';
const LOGO = 'https://lxpantosfashion.co.kr/mail-logo.png';

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
});

// ---------- CORS (homepage → this Worker) ----------
const ORIGINS = ['https://lxpantosfashion.co.kr', 'https://www.lxpantosfashion.co.kr', 'https://kohhousemac.github.io'];
export function cors(request) {
  const o = request.headers.get('origin') || '';
  return ORIGINS.includes(o) ? {
    'access-control-allow-origin': o,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  } : {};
}

// ---------- helpers ----------
const enc = new TextEncoder();
// Two trackers run: the MacBook task (TRACKER_TOKEN) and the cloud routine on
// the Mac mini (TRACKER_TOKEN_CLOUD). Either token is accepted.
function tokenOk(request, env) {
  const t = request.headers.get('x-tracker-token') || '';
  return [env.TRACKER_TOKEN, env.TRACKER_TOKEN_CLOUD].some((want) => {
    if (!want || t.length !== want.length) return false;
    let d = 0;
    for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ want.charCodeAt(i);
    return d === 0;
  });
}

export const normMbl = (s) => String(s || '').toUpperCase().replace(/[\s-]+/g, '');
// House B/L numbers (optional, several allowed): shown in mails only, tracking uses the MBL.
const normHbls = (s) => [...new Set(String(s || '').toUpperCase().split(/[,;\s]+/).map(normMbl).filter(Boolean))];
const hblText = (t) => (t.hbl || []).join(', ');
// Optional reference fields shown in mails (2026-12-09 user: PO No., Fashion No., remark).
const normRef = (s, max = 200) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const kstDate = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

async function listAll(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.BOOKINGS.list({ prefix: 't:', cursor });
    const vals = await Promise.all(page.keys.map((k) => env.BOOKINGS.get(k.name, 'json')));
    out.push(...vals.filter(Boolean));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out;
}

const put = (env, t, ttlDays) => env.BOOKINGS.put((t.kind === 'vsl' ? 'v:' : 't:') + t.id, JSON.stringify(t),
  ttlDays ? { expirationTtl: ttlDays * 86400 } : undefined);

// ---------- Excel uploads (staff page) ----------
const UPLOAD_MAX = 5 * 1024 * 1024;
export async function listUploads(env) {
  const page = await env.BOOKINGS.list({ prefix: 'up:' });
  const vals = await Promise.all(page.keys.map((k) => env.BOOKINGS.get(k.name, 'json')));
  return vals.filter(Boolean).sort((a, b) => b.at.localeCompare(a.at));
}
// Staff page → store the original file until the Mon/Wed/Fri task processes it.
export async function saveUpload(env, by, name, bytes, { customer = '', cc = [] } = {}) {
  name = normRef(decodeURIComponent(name || ''), 120) || 'upload.xlsx';
  if (!/\.(xlsx|xls|csv)$/i.test(name)) return [400, { error: 'Please upload an Excel file (.xlsx, .xls or .csv).' }];
  if (!bytes.byteLength) return [400, { error: 'The file is empty.' }];
  if (bytes.byteLength > UPLOAD_MAX) return [400, { error: 'The file is larger than 5 MB.' }];
  const pending = (await listUploads(env)).filter((u) => u.state === 'pending');
  if (pending.length >= 20) return [429, { error: 'Too many files are waiting. Please try again after the next run.' }];
  const up = { id: crypto.randomUUID(), name, customer, cc, size: bytes.byteLength, by, at: new Date().toISOString(), state: 'pending' };
  await env.BOOKINGS.put('upf:' + up.id, bytes, { expirationTtl: 30 * 86400 });
  await env.BOOKINGS.put('up:' + up.id, JSON.stringify(up), { expirationTtl: 60 * 86400 });
  return [201, { ok: true, id: up.id }];
}

// ---------- mails (English) ----------
// Outlook-safe layout (Outlook desktop renders with Word): fixed-width tables, bgcolor attributes,
// no div backgrounds / border-radius-dependent shapes / max-width; Malgun Gothic first (Windows), then Mac fonts.
const carrierEn = (k) => String(CARRIERS[k] || k).replace(/\s*\([^)]*[가-힣][^)]*\)/, '').trim();

const FONT = "'Malgun Gothic','맑은 고딕','Apple SD Gothic Neo','Segoe UI',Arial,sans-serif";
const INK = '#16171b', MUTED = '#77716a', LINE = '#e6e1d8', SOFT = '#f6f4f0', PAGE = '#efebe4';
const f = (size, color = INK, bold = false, extra = '') => `font-family:${FONT};font-size:${size}px;line-height:1.45;color:${color};${bold ? 'font-weight:bold;' : ''}${extra}`;
const label = (t) => `<div style="${f(11, MUTED, true, 'letter-spacing:1px;margin:0 0 4px')}">${t.toUpperCase()}</div>`;
const gap = (h) => `<tr><td height="${h}" style="font-size:0;line-height:0">&nbsp;</td></tr>`;
const section = (title, inner) => `${gap(22)}<tr><td class="px" style="padding:0 28px">
<div style="${f(13, INK, true, 'margin:0 0 8px')}">${title}</div>${inner}</td></tr>`;

// Full document with charset + viewport (2026-12-18: mails looked broken on phones and some clients).
// Card is fluid up to 640px; Outlook desktop (Word engine, no max-width) gets a fixed 640 table via MSO comments.
function frame(heading, sub, body) {
  return `<!doctype html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting">
<style>@media only screen and (max-width:620px){.px{padding-left:16px!important;padding-right:16px!important}.outer{padding:0!important}}</style></head>
<body style="margin:0;padding:0;background:${PAGE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}" style="background:${PAGE}">
<tr><td align="center" class="outer" style="padding:24px 10px">
<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:640px;background:#ffffff;border:1px solid ${LINE}">
<tr><td height="6" bgcolor="${RED}" style="background:${RED};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td class="px" style="padding:18px 28px 16px;border-bottom:1px solid ${LINE}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><img src="${LOGO}" alt="LX Pantos" height="24" style="display:block;border:0;height:24px"></td>
<td valign="middle" align="right" style="${f(11, MUTED, true, 'letter-spacing:1px')}">MBL ARRIVAL TRACKING</td>
</tr></table></td></tr>
${gap(24)}<tr><td class="px" style="padding:0 28px">
<div style="${f(22, INK, true, 'line-height:1.3')}">${heading}</div>
${sub ? `<div style="${f(14, '#4a463f', false, 'margin:8px 0 0;line-height:1.55')}">${sub}</div>` : ''}
</td></tr>
${body}
${gap(26)}<tr><td class="px" style="padding:0 28px 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${LINE};padding-top:14px;${f(11, '#9a948a', false, 'line-height:1.6')}">
LX Pantos Textile / Garment Schedule · MBL arrival tracking<br>
Values are read from the carrier's public tracking page and may change at the carrier's discretion.</td></tr></table>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

// Key/value rows on a soft background.
const kv = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${SOFT}" style="background:${SOFT}">
${rows.filter(Boolean).map(([k, v], i) => `<tr><td width="110" valign="top" style="padding:11px 14px;${i ? `border-top:1px solid ${LINE};` : ''}${f(12, MUTED)}">${k}</td><td valign="top" style="padding:11px 16px;${i ? `border-top:1px solid ${LINE};` : ''}${f(14, INK, true)}">${v}</td></tr>`).join('')}
</table>`;

const pill = (text, color, bg) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${bg}" style="background:${bg};padding:5px 14px;border-radius:12px;${f(12, color, true)}">${text}</td></tr></table>`;

export async function confirmMail(env, t) {
  const html = frame('Tracking started', `We'll check the carrier's tracking page every morning (Korea time) and send you a daily report until arrival at the port of discharge is confirmed. Tracking then ends automatically.`,
    section('Registration', kv([
      ['MBL', esc(t.mbl)],
      hblText(t) ? ['HBL', esc(hblText(t))] : null,
      t.customer ? ['Customer', esc(t.customer)] : null,
      t.po ? ['PO No.', esc(t.po)] : null,
      t.fashion ? ['Fashion No.', esc(t.fashion)] : null,
      t.memo ? ['Remark', esc(t.memo)] : null,
      ['Carrier', esc(carrierEn(t.carrier))],
      ['To', esc(t.email)],
      (t.cc || []).length ? ['Cc', esc(t.cc.join(', '))] : null,
    ])));
  await sendMail(env, [t.email], `[LX Pantos] MBL ${t.mbl}${hblText(t) ? ' / HBL ' + hblText(t) : ''} — arrival tracking started (${carrierEn(t.carrier)})`, html, t.cc || []);
}

// Bulk (Excel) registration: one mail per requester listing every MBL added for them.
async function bulkSummaryMail(env, email, items) {
  // One block per MBL (a 4-column table was too narrow on phones).
  const rows = items.map((t, i) => {
    const refs = [hblText(t) && 'HBL ' + hblText(t), t.po && 'PO ' + t.po, t.fashion && 'Fashion ' + t.fashion].filter(Boolean).join(' · ');
    return `<tr><td style="padding:11px 14px;${i ? `border-top:1px solid ${LINE};` : ''}">
<div style="${f(14, INK, true)}">${esc(t.mbl)}<span style="${f(12, MUTED)}">&nbsp;&nbsp;${esc(carrierEn(t.carrier))}</span></div>
${refs ? `<div style="${f(12, MUTED, false, 'margin-top:2px')}">${esc(refs)}</div>` : ''}</td></tr>`;
  }).join('');
  const html = frame(`Tracking started for ${items.length} MBL${items.length > 1 ? 's' : ''}`,
    `${items[0].customer ? `Customer: <b>${esc(items[0].customer)}</b>. ` : ''}These shipments were registered from an Excel upload. We'll check each carrier's tracking page every morning (Korea time) and send a daily report per MBL until arrival at the port of discharge.`,
    section('Registered', `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${SOFT}" style="background:${SOFT}">${rows}</table>`));
  const cc = [...new Set(items.flatMap((t) => t.cc || []))].filter((e) => e !== email).slice(0, MAX_CC);
  await sendMail(env, [email], `[LX Pantos] Arrival tracking started — ${items.length} MBL${items.length > 1 ? 's' : ''} (${items.slice(0, 3).map((t) => t.mbl).join(', ')}${items.length > 3 ? ' …' : ''})`, html, cc);
}

// Result of an upload for the staff member who uploaded it.
async function uploadResultMail(env, up) {
  const r = up.result;
  const list = (title, arr) => arr.length ? section(title, kv(arr.slice(0, 60).map((x) => [esc(x.row ? 'Row ' + x.row : ''), esc(`${x.mbl || ''} ${x.reason || ''}`.trim())]))) : '';
  const html = frame(`Excel upload processed: ${esc(up.name)}${up.customer ? ` (${esc(up.customer)})` : ''}`,
    `${r.added} added · ${r.merged} already tracked (updated) · ${r.errors.length} not registered.`,
    list('Not registered', r.errors));
  await sendMail(env, [up.by], `[LX Pantos] MBL Excel upload processed — ${r.added} added, ${r.errors.length} not registered (${up.name})`, html);
}

const STATUS_EN = {
  in_transit: 'In transit', arrived: 'Arrived at POD', not_found: 'Not found',
  blocked: 'Carrier site unavailable today', not_departed: 'Not yet departed',
};
const STATUS_COLOR = { in_transit: '#1d5fc2', arrived: '#1f7a50', not_departed: '#a8650f', not_found: '#b8322a', blocked: '#6b665f' };
const STATUS_BG = { in_transit: '#e3edfb', arrived: '#e2f3ea', not_departed: '#fbf0dc', not_found: '#fbe6e3', blocked: '#eeebe6' };

function fmtDate(s) { return s ? esc(String(s)) : '-'; }
function dayDiff(a, b) {
  const x = Date.parse(String(a).slice(0, 10)), y = Date.parse(String(b).slice(0, 10));
  return isNaN(x) || isNaN(y) ? null : Math.round((y - x) / 864e5);
}
const plural = (n, w) => `${n} ${w}${Math.abs(n) === 1 ? '' : 's'}`;

// Vessel position block: map image (inline, cid:vesselmap) + what VesselFinder shows. No raw coordinates/speed/course.
function posSection(r) {
  const p = r.position;
  if (!p) return '';
  const now = [p.area, p.status].filter(Boolean).join(' · ');
  const note = `VesselFinder${p.received ? ' · ' + esc(p.received) : ''}${p.approx ? ' · approximate area' : ''}`;
  return section(`Vessel position&nbsp;&nbsp;<span style="${f(12, MUTED)}">${note}</span>`,
    `${r.hasMap ? `<img src="cid:vesselmap" alt="Vessel position map" width="584" style="display:block;width:100%;max-width:584px;height:auto;border:1px solid ${LINE}"><div style="font-size:0;line-height:0;height:10px">&nbsp;</div>` : ''}
${kv([now ? ['Now', esc(now)] : null, p.destination ? ['Next port', esc(p.destination)] : null, p.lastPort ? ['Last port', esc(p.lastPort)] : null])}
${p.url ? `<div style="${f(12, RED, true, 'margin:10px 0 0')}"><a href="${esc(p.url)}" style="color:${RED};text-decoration:none">View on VesselFinder &rarr;</a></div>` : ''}`);
}

export async function reportMail(env, t, r, prev, inline = []) {
  // Original (first reported) date struck through, new date beside it with the day difference.
  const first = t.first || {};
  const dateBlock = (key, actual) => {
    const now = r[key], orig = first[key], before = prev && prev.status !== 'blocked' ? prev[key] : '';
    let dateColor = INK;
    let note = r[actual] ? `<span style="color:#1f7a50;font-weight:bold">Actual</span>` : 'Estimated';
    if (orig && now && orig !== now && dayDiff(orig, now) !== 0) {
      const d = dayDiff(orig, now);
      const tagTxt = d == null ? 'changed' : d > 0 ? `delayed ${plural(d, 'day')}` : `${plural(-d, 'day')} earlier`;
      if (!r[actual]) dateColor = '#c0392b';
      note += ` · <s style="color:#a59f95">${esc(orig)}</s> <span style="color:#c0392b;font-weight:bold">${tagTxt}</span>`;
    }
    if (before && now && before !== now && before !== orig) note += `<br>yesterday ${esc(before)}`;
    else if (before && now && before !== now && !(orig && orig !== now)) note += ` · <span style="color:#c0392b">changed from ${esc(before)}</span>`;
    return `<div style="${f(22, dateColor, true, 'line-height:1.2')}">${fmtDate(r[actual] || now)}</div><div style="${f(12, MUTED, false, 'margin-top:4px;line-height:1.5')}">${note}</div>`;
  };
  const final = r.status === 'arrived';
  const stopped = !final && t.state !== 'active';
  const color = STATUS_COLOR[r.status] || RED;

  // From / To stacked (side-by-side columns overflowed on phones).
  const leg = (title, port, dlabel, block, top) => `<tr><td valign="top" style="padding:16px 18px;${top ? `border-top:1px solid ${LINE};` : ''}">${label(title)}
<div style="${f(15, INK, true, 'line-height:1.35;margin:0 0 10px')}">${esc(port || '-')}</div>${label(dlabel)}${block}</td></tr>`;
  const route = `${gap(18)}<tr><td class="px" class="px" style="padding:0 28px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE}">
${leg('From · POL', r.pol, r.atd ? 'Departed' : 'ETD', dateBlock('etd', 'atd'))}
${leg('To · POD', r.pod, r.ata ? 'Arrived' : 'ETA', dateBlock('eta', 'ata'), true)}
</table></td></tr>`;

  const details = section('Shipment', kv([
    ['MBL', esc(t.mbl)],
    hblText(t) ? ['HBL', esc(hblText(t))] : null,
    t.customer ? ['Customer', esc(t.customer)] : null,
    t.po ? ['PO No.', esc(t.po)] : null,
    t.fashion ? ['Fashion No.', esc(t.fashion)] : null,
    t.memo ? ['Remark', esc(t.memo)] : null,
    ['Carrier', esc(carrierEn(t.carrier))],
    ['Vessel / Voyage', esc([r.vessel, r.voyage].filter(Boolean).join(' / ') || '-')],
    r.transshipment ? ['Transshipment', esc(r.transshipment)] : null,
  ]));

  const evs = (r.events || []).slice(-10).reverse();
  const events = evs.length ? section('Latest events', `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${evs.map((e, i) => `<tr>
<td width="22" valign="top" style="${f(14, i ? '#cfc8bd' : color, true)};padding:0 0 12px">&#9679;</td>
<td valign="top" style="padding:0 0 12px">
<div style="${f(14, INK, !i)}">${esc(e.event || '')}</div>
<div style="${f(12, MUTED, false, 'margin-top:2px')}">${fmtDate(e.date)}${e.location ? ' · ' + esc(e.location) : ''}${e.vessel ? ' · ' + esc([e.vessel, e.voyage].filter(Boolean).join(' / ')) : ''}</div>
</td></tr>`).join('')}</table>`) : '';

  const endNote = final ? 'Arrival at the port of discharge is confirmed. Tracking for this MBL is now finished.'
    : stopped ? 'The carrier has not shown this number for several days, so tracking has ended. Please check the MBL number and carrier and register again.' : '';
  // Schedule changes vs the first report, repeated at the top next to the status so they're seen first.
  const shortD = (v) => esc(String(v).slice(5).replace('-', '/'));
  const moves = [['ETD', 'etd', 'atd'], ['ETA', 'eta', 'ata']].map(([name, key, actual]) => {
    const orig = first[key], now = r[key];
    if (!orig || !now || orig === now || r[actual] || final) return null;
    const d = dayDiff(orig, now);
    if (d === 0) return null;
    const what = d == null || d === 0 ? 'changed' : d > 0 ? `delayed ${plural(d, 'day')}` : `${plural(-d, 'day')} earlier`;
    return `${name} ${what}&nbsp;&nbsp;<s style="color:#a59f95;font-weight:normal">${shortD(orig)}</s> &rarr; ${shortD(now)}`;
  }).filter(Boolean);
  const topRow = `${pill(esc(STATUS_EN[r.status] || r.status), color, STATUS_BG[r.status] || '#fbe6e3')}${moves.length ? `<div style="font-size:0;line-height:0;height:10px">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#fbe6e3" style="background:#fbe6e3;border-left:4px solid #c0392b;padding:10px 14px;${f(15, '#c0392b', true, 'line-height:1.6')}">${moves.join('<br>')}</td></tr></table>` : ''}`;
  const body = `${gap(14)}<tr><td class="px" style="padding:0 28px">${topRow}</td></tr>
${route}${details}${posSection(r)}${events}
${gap(8)}<tr><td class="px" style="padding:0 28px;${f(12, MUTED)}">Checked ${esc(r.checkedAt || '')} KST${r.sourceUrl ? ` · <a href="${esc(r.sourceUrl)}" style="color:${RED};text-decoration:none;font-weight:bold">Carrier page &rarr;</a>` : ''}</td></tr>
${endNote ? `${gap(14)}<tr><td class="px" style="padding:0 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${final ? '#e2f3ea' : SOFT}" style="padding:12px 16px;${f(13, final ? '#1f6b47' : INK)}">${endNote}</td></tr></table></td></tr>` : ''}`;

  const etaMoved = first.eta && r.eta && first.eta !== r.eta && dayDiff(first.eta, r.eta) !== 0;
  const tag = final ? 'Arrived' : r.status === 'not_found' ? 'Not found' : r.status === 'blocked' ? 'Carrier site unavailable'
    : etaMoved ? (() => { const d = dayDiff(first.eta, r.eta); const w = d > 0 ? `ETA delayed ${plural(d, 'day')}` : d < 0 ? `ETA ${plural(-d, 'day')} earlier` : 'ETA changed';
      return `${w} ${first.eta.slice(5, 10)} → ${r.eta.slice(5, 10)}`; })()
    : (() => { const d = first.etd && r.etd && first.etd !== r.etd && !r.atd ? dayDiff(first.etd, r.etd) : null;
      return `ETA ${r.eta || '-'}${d ? ` · ETD ${d > 0 ? `delayed ${plural(d, 'day')}` : `${plural(-d, 'day')} earlier`}` : ''}`; })();
  await sendMail(env, [t.email], `[LX Pantos] MBL ${t.mbl}${hblText(t) ? ' / HBL ' + hblText(t) : ''} — ${tag} (${kstDate().slice(5).replace('-', '/')})`,
    frame(`MBL ${esc(t.mbl)}${hblText(t) ? `<div style="${f(14, MUTED, false, 'margin-top:4px')}">HBL ${esc(hblText(t))}</div>` : ''}`, r.summary ? esc(r.summary) : '', body), t.cc || [], inline);
}

// Plain page for the stop link.
const page = (msg) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>LX Pantos · Tracking</title><body style="font-family:${FONT};padding:40px 20px;color:#1d1d1f;max-width:560px;margin:0 auto;line-height:1.6"><p>${msg}</p><p style="margin-top:28px"><a href="https://lxpantosfashion.co.kr/" style="color:${RED}">lxpantosfashion.co.kr</a></p></body>`,
  { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function stopConfirmMail(env, email, what0, owner, link) {
  const what = owner ? `Tracking of ${esc(what0)} will end for you and everyone in Cc.` : `Your address (${esc(email)}) will be removed from Cc. Tracking continues for the others.`;
  const btn = `${gap(20)}<tr><td class="px" style="padding:0 28px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${RED}" style="background:${RED};border-radius:6px;padding:12px 22px"><a href="${link}" style="${f(14, '#ffffff', true, 'text-decoration:none')}">${owner ? 'Open stop page' : 'Open Cc removal page'}</a></td></tr></table>
<div style="${f(12, MUTED, false, 'margin-top:10px')}">The page opens with a confirm button; nothing changes until you press it. The link works for ${STOP_KEY_HOURS} hours. If you did not ask for this, ignore this mail.</div></td></tr>`;
  await sendMail(env, [email], `[LX Pantos] ${what0} — confirm stop request`, frame('Stop request', what, btn), []);
}

async function stoppedMail(env, t) {
  if (t.kind === 'vsl') {
    const name = [t.vessel, t.voyage].filter(Boolean).join(' ');
    return sendMail(env, [t.email], `[LX Pantos] Vessel ${name} — tracking stopped`,
      frame('Tracking stopped', `Tracking of this vessel was stopped at the request of ${esc(t.stoppedBy || t.email)}. No more mails will be sent.`,
        section('Vessel', kv([['Vessel', esc(t.vessel)], t.voyage ? ['Voyage', esc(t.voyage)] : null, ['Carrier', esc(carrierEn(t.carrier))], ['Destination', esc(t.port)]]))), t.cc || []);
  }
  await sendMail(env, [t.email], `[LX Pantos] MBL ${t.mbl}${hblText(t) ? ' / HBL ' + hblText(t) : ''} — tracking stopped`,
    frame('Tracking stopped', `Tracking of this MBL was stopped at the request of ${esc(t.stoppedBy || t.email)}. No more mails will be sent.`,
      section('Shipment', kv([['MBL', esc(t.mbl)], hblText(t) ? ['HBL', esc(hblText(t))] : null, ['Carrier', esc(carrierEn(t.carrier))]]))), t.cc || []);
}

// ---------- handlers ----------
// Validates and stores one request → [status, data, tracking?]. bulk (Excel upload): no per-IP
// limit, no confirm mail (one summary mail per requester instead), `all` shared across rows.
async function register(env, body, { bulk = false, ip = 'local', all = null } = {}) {
  const mbl = normMbl(body.mbl);
  const carrier = String(body.carrier || '');
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[A-Z0-9]{6,25}$/.test(mbl)) return [400, { error: 'MBL 번호를 확인해 주세요 (영문·숫자 6~25자).' }];
  if (!CARRIERS[carrier]) return [400, { error: '선사를 선택해 주세요.' }];
  const hbl = normHbls(body.hbl);
  if (hbl.length > 10 || hbl.some((h) => !/^[A-Z0-9]{4,25}$/.test(h))) return [400, { error: 'HBL 번호를 확인해 주세요 (영문·숫자, 쉼표로 구분, 최대 10개).' }];
  const po = normRef(body.po), fashion = normRef(body.fashion), memo = normRef(body.memo, 300), customer = normRef(body.customer, 40);
  if (!MAIL_RE.test(email)) return [400, { error: `메일은 ${MAIL_DOMAINS_TXT} 주소만 가능합니다.` }];
  const ccIn = (Array.isArray(body.cc) ? body.cc : String(body.cc || '').split(/[,;\s]+/))
    .map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  const cc = [...new Set(ccIn)].filter((e) => e !== email);
  const badCc = cc.filter((e) => !MAIL_RE.test(e));
  if (badCc.length) return [400, { error: `CC도 ${MAIL_DOMAINS_TXT} 주소만 가능합니다: ${badCc.join(', ')}` }];
  if (cc.length > MAX_CC) return [400, { error: `CC는 ${MAX_CC}명까지 넣을 수 있습니다.` }];

  const ipKey = 'mrl:' + kstDate() + ':' + ip;
  const n = bulk ? 0 : Number(await env.BOOKINGS.get(ipKey)) || 0;
  if (n >= PER_IP_DAY) return [429, { error: '오늘 등록 가능 건수를 넘었습니다. 내일 다시 시도해 주세요.' }];

  all = all || (await listAll(env)).filter((t) => t.state === 'active');
  const dup = all.find((t) => t.mbl === mbl && t.email === email);
  if (dup) {
    const merged = [...new Set([...(dup.cc || []), ...cc])].slice(0, MAX_CC);
    const hbls = [...new Set([...(dup.hbl || []), ...hbl])].slice(0, 10);
    let refs = false;
    for (const [k, v] of [['customer', customer], ['po', po], ['fashion', fashion], ['memo', memo]]) if (v && v !== dup[k]) { dup[k] = v; refs = true; }
    if (refs || merged.length !== (dup.cc || []).length || hbls.length !== (dup.hbl || []).length) { dup.cc = merged; dup.hbl = hbls; await put(env, dup); }
    return [200, { ok: true, already: true, id: dup.id, cc: dup.cc || [], message: '이미 추적 중인 MBL입니다.' }, dup];
  }
  if (all.length >= ACTIVE_LIMIT) return [429, { error: '현재 추적 건수가 많아 잠시 후 다시 시도해 주세요.' }];
  // Excel uploads come from signed-in staff, so only the overall limit applies to them.
  if (!bulk && all.filter((t) => t.email === email).length >= PER_EMAIL_LIMIT) return [429, { error: `한 사람당 ${PER_EMAIL_LIMIT}건까지 추적할 수 있습니다.` }];

  const t = {
    id: crypto.randomUUID(), mbl, hbl, customer, po, fashion, memo, carrier, email, cc, state: 'active',
    createdAt: new Date().toISOString(), lastReport: null, notFound: 0, reports: 0,
  };
  await put(env, t);
  all.push(t);
  if (bulk) return [201, { ok: true, id: t.id }, t];
  await env.BOOKINGS.put(ipKey, String(n + 1), { expirationTtl: 2 * 86400 });
  try { await confirmMail(env, t); } catch (e) { console.error('confirm mail', e); }
  return [201, { ok: true, id: t.id }, t];
}

export async function handleMbl(request, env, url) {
  const c = cors(request);

  if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/mbl')) return new Response(null, { status: 204, headers: c });

  if (url.pathname === '/api/mbl/carriers' && request.method === 'GET') return json(CARRIERS, 200, c);

  // New request from the homepage footer.
  if (url.pathname === '/api/mbl' && request.method === 'POST') {
    const [status, data] = await register(env, await request.json().catch(() => ({})), { ip: request.headers.get('cf-connecting-ip') || 'local' });
    return json(data, status, c);
  }

  // Map drawing helper for the tracker task (public, no data).
  if (url.pathname === '/mbl/map.js' && request.method === 'GET') {
    return new Response(MAP_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=300' } });
  }

  // ----- stop request (2026-12-09) -----
  // Homepage form → POST /api/mbl/stop {mbl, email}. If that address is the registrant or a Cc of an
  // active tracking of that MBL, it gets a mail with a link to /mbl/stop?k=<key>. The link only opens a
  // page with a button; the stop happens on the button's POST, so mail scanners that open links can't
  // stop anything. Registrant → tracking ends (everyone gets a last mail). Cc → only removed from Cc.
  if (url.pathname === '/api/mbl/stop' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const mbl = normMbl(body.mbl);
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[A-Z0-9]{6,25}$/.test(mbl)) return json({ error: 'MBL 번호를 확인해 주세요 (영문·숫자 6~25자).' }, 400, c);
    if (!MAIL_RE.test(email)) return json({ error: `메일은 ${MAIL_DOMAINS_TXT} 주소만 가능합니다.` }, 400, c);
    const ipKey = 'msr:' + kstDate() + ':' + (request.headers.get('cf-connecting-ip') || 'local');
    const n = Number(await env.BOOKINGS.get(ipKey)) || 0;
    if (n >= PER_IP_DAY) return json({ error: '오늘 요청 가능 건수를 넘었습니다. 내일 다시 시도해 주세요.' }, 429, c);
    await env.BOOKINGS.put(ipKey, String(n + 1), { expirationTtl: 2 * 86400 });
    const hits = (await listAll(env)).filter((t) => t.state === 'active' && t.mbl === mbl && (t.email === email || (t.cc || []).includes(email)));
    if (hits.length) {
      const key = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await env.BOOKINGS.put('sk:' + key, JSON.stringify({ kind: 'mbl', label: 'MBL ' + mbl, email, mbl, ids: hits.map((t) => t.id) }), { expirationTtl: STOP_KEY_HOURS * 3600 });
      const owner = hits.some((t) => t.email === email);
      try { await stopConfirmMail(env, email, 'MBL ' + mbl, owner, `${new URL(request.url).origin}/mbl/stop?k=${key}`); } catch (e) { console.error('stop mail', e); }
    }
    // Same answer either way, so the form can't be used to find out who tracks what.
    return json({ ok: true, message: '등록된 메일이면 확인 메일을 보냈습니다. 메일 안의 버튼을 눌러야 중단됩니다 (48시간 안).' }, 200, c);
  }

  if (url.pathname === '/mbl/stop' && (request.method === 'GET' || request.method === 'POST')) {
    let key = url.searchParams.get('k') || '';
    if (request.method === 'POST') key = String((await request.formData().catch(() => new FormData())).get('k') || key);
    const rec = /^[0-9a-f]{40}$/.test(key) ? await env.BOOKINGS.get('sk:' + key, 'json') : null;
    if (!rec) return page(key ? '이 링크는 만료됐거나 이미 사용됐습니다. 홈페이지에서 다시 요청해 주세요.<br>This link has expired or was already used.'
      : '추적 중단은 홈페이지(MBL 도착 추적·모선 추적 창 아래 "추적 중단 요청")에서 요청할 수 있습니다.<br>To stop tracking, use "Stop request" on the homepage.');
    const list = (await Promise.all(rec.ids.map((id) => env.BOOKINGS.get((rec.kind === 'vsl' ? 'v:' : 't:') + id, 'json')))).filter((t) => t && t.state === 'active');
    const owner = list.some((t) => t.email === rec.email);
    if (request.method === 'GET') {
      if (!list.length) return page(`${esc(rec.label || 'MBL ' + rec.mbl)}: 이미 추적이 끝났습니다. / Tracking has already ended.`);
      const what = owner ? `${esc(rec.label || 'MBL ' + rec.mbl)} 추적을 <b>중단</b>합니다. 등록자와 CC 모두 더 이상 메일을 받지 않습니다.<br>Stop tracking ${esc(rec.label || 'MBL ' + rec.mbl)} for everyone.`
        : `${esc(rec.label || 'MBL ' + rec.mbl)} 추적 메일의 CC에서 <b>${esc(rec.email)}</b> 을(를) 뺍니다. 추적은 계속됩니다.<br>Remove ${esc(rec.email)} from Cc. Tracking continues.`;
      return page(`${what}<form method="post" action="/mbl/stop" style="margin-top:22px"><input type="hidden" name="k" value="${key}"><button type="submit" style="font:inherit;font-weight:bold;color:#fff;background:${RED};border:0;border-radius:8px;padding:12px 22px;cursor:pointer">${owner ? '추적 중단 확인 / Stop tracking' : 'CC에서 빼기 / Remove me from Cc'}</button></form>`);
    }
    await env.BOOKINGS.delete('sk:' + key);
    for (const t of list) {
      if (t.email === rec.email) {
        t.state = 'stopped'; t.stoppedAt = new Date().toISOString(); t.stoppedBy = rec.email;
        await put(env, t, KEEP_DONE_DAYS);
        try { await stoppedMail(env, t); } catch (e) { console.error('stopped mail', e); }
      } else if ((t.cc || []).includes(rec.email)) {
        t.cc = t.cc.filter((e) => e !== rec.email);
        await put(env, t);
      }
    }
    return page(owner ? `${esc(rec.label || 'MBL ' + rec.mbl)} 추적을 중단했습니다. / Tracking stopped.` : `${esc(rec.label || 'MBL ' + rec.mbl)} 추적 메일 CC에서 ${esc(rec.email)} 을(를) 뺐습니다. / Removed from Cc.`);
  }

  // ----- admin (tracker token) -----
  // GET  /api/mbl/admin/list                      → every stored tracking (registrant, Cc, state)
  // POST /api/mbl/admin/cc-remove {email, registrant?} → drop that address from Cc of active trackings
  if (url.pathname === '/api/mbl/admin/list' && request.method === 'GET') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const list = (await listAll(env)).map((t) => ({ id: t.id, mbl: t.mbl, carrier: t.carrier, email: t.email, cc: t.cc || [], state: t.state, createdAt: t.createdAt }));
    return json({ count: list.length, items: list });
  }
  if (url.pathname === '/api/mbl/admin/cc-remove' && request.method === 'POST') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const reg = String(body.registrant || '').trim().toLowerCase();
    if (!email) return json({ error: 'email required' }, 400);
    const changed = [];
    for (const t of await listAll(env)) {
      if (t.state !== 'active' || (reg && t.email !== reg) || !(t.cc || []).includes(email)) continue;
      t.cc = t.cc.filter((e) => e !== email); await put(env, t); changed.push({ id: t.id, mbl: t.mbl, email: t.email, cc: t.cc });
    }
    return json({ ok: true, changed });
  }

  // ----- Excel bulk upload (tracker side) -----
  // The staff page stores the original file ("up:<id>" meta, "upf:<id>" bytes). Mon/Wed/Fri the Claude
  // task reads it, sends back the rows it understood plus the ones it couldn't, and this registers them.
  if (url.pathname === '/api/mbl/uploads/pending' && request.method === 'GET') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const items = (await listUploads(env)).filter((u) => u.state === 'pending');
    return json({ count: items.length, items, carriers: Object.keys(CARRIERS) });
  }
  const upf = /^\/api\/mbl\/uploads\/([0-9a-f-]{36})\/(file|process)$/.exec(url.pathname);
  if (upf) {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const up = await env.BOOKINGS.get('up:' + upf[1], 'json');
    if (!up) return json({ error: 'not found' }, 404);
    if (upf[2] === 'file' && request.method === 'GET') {
      const bytes = await env.BOOKINGS.get('upf:' + up.id, 'arrayBuffer');
      if (!bytes) return json({ error: 'file gone' }, 410);
      return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(up.name) } });
    }
    if (upf[2] === 'process' && request.method === 'POST') {
      if (up.state !== 'pending') return json({ error: 'already ' + up.state }, 409);
      const b = await request.json().catch(() => ({}));
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 300) : [];
      const errors = (Array.isArray(b.skipped) ? b.skipped : []).slice(0, 300)
        .map((x) => ({ row: Number(x.row) || 0, mbl: normRef(x.mbl, 40), reason: normRef(x.reason, 120) }));
      const all = (await listAll(env)).filter((t) => t.state === 'active');
      const added = new Map();   // requester → new trackings
      let merged = 0;
      for (const row of rows) {
        // Requester column missing → the staff member who uploaded the file gets the mails.
        // Upload's customer + checked HQ PICs apply to every row (Cc capped like the homepage form).
        const rowCc = Array.isArray(row.cc) ? row.cc : String(row.cc || '').split(/[,;\s]+/);
        const email = String(row.email || up.by).trim().toLowerCase();
        const cc = [...new Set([...(up.cc || []), ...rowCc].map((e) => String(e).trim().toLowerCase()).filter((e) => e && e !== email))].slice(0, MAX_CC);
        const [status, data, t] = await register(env, { ...row, email, cc, customer: up.customer }, { bulk: true, all });
        if (status === 201) added.set(t.email, [...(added.get(t.email) || []), t]);
        else if (status === 200) merged++;
        else errors.push({ row: Number(row.row) || 0, mbl: normMbl(row.mbl), reason: data.error });
      }
      for (const [email, items] of added) {
        try { await bulkSummaryMail(env, email, items); } catch (e) { console.error('bulk mail', e); }
      }
      up.state = 'done'; up.doneAt = new Date().toISOString();
      up.result = { added: [...added.values()].reduce((n, a) => n + a.length, 0), merged, errors };
      // Processed uploads are removed entirely (2026-12-18 user: don't let old files pile up);
      // the uploader keeps the result mail. Mark done first so a retry can't register twice.
      await env.BOOKINGS.put('up:' + up.id, JSON.stringify(up), { expirationTtl: 86400 });
      await env.BOOKINGS.delete('upf:' + up.id);
      try { await uploadResultMail(env, up); } catch (e) { console.error('upload mail', e); }
      await env.BOOKINGS.delete('up:' + up.id);
      return json({ ok: true, ...up.result });
    }
  }

  // ----- tracker (Claude scheduled task) -----
  if (url.pathname === '/api/mbl/queue' && request.method === 'GET') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const now = Date.now();
    const list = [];
    for (const t of await listAll(env)) {
      if (t.state !== 'active') continue;
      if (now - Date.parse(t.createdAt) > MAX_DAYS * 86400e3) {
        t.state = 'expired'; await put(env, t, KEEP_DONE_DAYS); continue;
      }
      list.push({ id: t.id, mbl: t.mbl, carrier: t.carrier, createdAt: t.createdAt, last: t.lastReport, reportedToday: t.lastReportDate === kstDate() });
    }
    list.sort((a, b) => a.carrier.localeCompare(b.carrier) || a.createdAt.localeCompare(b.createdAt));
    return json({ today: kstDate(), count: list.length, items: list });
  }

  const rep = /^\/api\/mbl\/([0-9a-f-]{36})\/report$/.exec(url.pathname);
  if (rep && request.method === 'POST') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const t = await env.BOOKINGS.get('t:' + rep[1], 'json');
    if (!t) return json({ error: 'not found' }, 404);
    if (t.state !== 'active') return json({ ok: true, skipped: 'not active', state: t.state });
    const b = await request.json().catch(() => ({}));
    // resend: true re-sends today's mail once (e.g. after a mail layout change), without counting a new day.
    const resend = b.resend === true && t.lastReportDate === kstDate() && t.resentDate !== kstDate();
    if (t.lastReportDate === kstDate() && !resend) return json({ ok: true, skipped: 'already reported today' });
    const status = String(b.status || '');
    if (!STATUS_EN[status]) return json({ error: 'status must be one of ' + Object.keys(STATUS_EN).join(', ') }, 400);
    const s = (v, n = 80) => (v == null ? '' : String(v).slice(0, n));
    const r = {
      status, summary: s(b.summary, 200), vessel: s(b.vessel), voyage: s(b.voyage), pol: s(b.pol), pod: s(b.pod),
      etd: s(b.etd, 20), atd: s(b.atd, 20), eta: s(b.eta, 20), ata: s(b.ata, 20), transshipment: s(b.transshipment, 300),
      sourceUrl: /^https:\/\//.test(b.sourceUrl || '') ? s(b.sourceUrl, 300) : '',
      events: (Array.isArray(b.events) ? b.events : []).slice(-20).map((e) => ({
        date: s(e.date, 20), location: s(e.location), event: s(e.event, 120), vessel: s(e.vessel), voyage: s(e.voyage, 30),
      })),
      checkedAt: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '),
    };
    const pos = b.position && typeof b.position === 'object' ? b.position : null;
    if (pos) {
      r.position = {
        area: s(pos.area), status: s(pos.status), speed: s(pos.speed, 10), course: s(pos.course, 10), destination: s(pos.destination),
        lastPort: s(pos.lastPort, 120), received: s(pos.received, 40), approx: !!pos.approx,
        url: /^https:\/\/www\.vesselfinder\.com\//.test(pos.url || '') ? s(pos.url, 200) : '',
      };
    }
    // Map image: PNG data URL drawn by /mbl/map.js in the tracker's browser (kept out of KV; mailed inline only).
    const inline = [];
    const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.mapImage || ''));
    if (m && m[2].length < 900000) { inline.push({ cid: 'vesselmap', mime: 'image/' + m[1], data: m[2] }); r.hasMap = true; }
    const prev = resend ? (t.prevReport || null) : t.lastReport;
    if (resend) t.resentDate = kstDate();
    else {
      t.prevReport = t.lastReport;
      t.notFound = status === 'not_found' ? (t.notFound || 0) + 1 : 0;
      if (status === 'arrived') { t.state = 'arrived'; t.arrivedAt = new Date().toISOString(); }
      else if (t.notFound >= NOT_FOUND_STOP) { t.state = 'not_found'; }
    }
    // Remember the first published ETD/ETA so later mails can show "original → new".
    t.first = t.first || {};
    if (!t.first.etd && r.etd) t.first.etd = r.etd;
    if (!t.first.eta && r.eta) t.first.eta = r.eta;
    t.lastReport = r; t.lastReportDate = kstDate(); if (!resend) t.reports = (t.reports || 0) + 1;
    // "blocked" means we could not look today: tell the person only once in a row.
    const quiet = status === 'blocked' && prev && prev.status === 'blocked';
    if (!quiet) await reportMail(env, t, r, prev, inline);
    await put(env, t, t.state === 'active' ? undefined : KEEP_DONE_DAYS);
    return json({ ok: true, mailed: !quiet, state: t.state, resent: resend });
  }

  return null;
}

// window.lxVesselMap({lat, lon, cog, name, zoom}) -> Promise<"data:image/png;base64,...">
// Draws OpenStreetMap tiles around the vessel position on a canvas with a heading marker.
const MAP_JS = `window.lxVesselMap = async function (o) {
  // 600x300 map drawn at 2x (tiles of zoom+1) - Esri Ocean basemap + English reference labels; JPEG to keep mail small.
  var S = 2, W = 600 * S, H = 300 * S, T = 256, z = (o.approx ? Math.min(o.zoom || 5, 5) : (o.zoom || 6)) + 1, lat = +o.lat, lon = +o.lon;
  var n = Math.pow(2, z), xt = (lon + 180) / 360 * n;
  var yt = (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n;
  var x0 = xt * T - W / 2, y0 = yt * T - H / 2;
  var c = document.createElement('canvas'); c.width = W; c.height = H; var g = c.getContext('2d');
  g.fillStyle = '#c7dbe8'; g.fillRect(0, 0, W, H);
  async function layer(svc) {
    var jobs = [];
    for (var tx = Math.floor(x0 / T); tx <= Math.floor((x0 + W) / T); tx++) for (var ty = Math.floor(y0 / T); ty <= Math.floor((y0 + H) / T); ty++) {
      if (ty < 0 || ty >= n) continue;
      (function (tx, ty) { jobs.push(new Promise(function (res) {
        var im = new Image(); im.crossOrigin = 'anonymous';
        im.onload = function () { g.drawImage(im, tx * T - x0, ty * T - y0, T, T); res(); }; im.onerror = function () { res(); };
        im.src = 'https://server.arcgisonline.com/ArcGIS/rest/services/' + svc + '/MapServer/tile/' + z + '/' + ty + '/' + (((tx % n) + n) % n);
      })); })(tx, ty);
    }
    await Promise.all(jobs);
  }
  await layer('Ocean/World_Ocean_Base');
  await layer('Ocean/World_Ocean_Reference');
  var cx = W / 2, cy = H / 2;
  if (o.approx) {
    g.beginPath(); g.arc(cx, cy, 34 * S, 0, 2 * Math.PI); g.fillStyle = 'rgba(165,0,52,.12)'; g.fill();
    g.lineWidth = 1.5 * S; g.strokeStyle = 'rgba(165,0,52,.6)'; g.setLineDash([5 * S, 4 * S]); g.stroke(); g.setLineDash([]);
  }
  g.save(); g.translate(cx, cy); g.rotate(((+o.cog || 0) * Math.PI) / 180); g.scale(S, S);
  g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 4;
  g.beginPath(); g.moveTo(0, -14); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath();
  g.fillStyle = '#a50034'; g.fill(); g.shadowBlur = 0; g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); g.restore();
  if (o.name) {
    g.font = 'bold ' + 13 * S + 'px Arial, sans-serif'; var tw = g.measureText(o.name).width, bx = cx + 18 * S, by = cy - 26 * S;
    g.fillStyle = 'rgba(255,255,255,.95)'; g.strokeStyle = 'rgba(0,0,0,.15)'; g.lineWidth = S;
    g.beginPath(); g.rect(bx, by, tw + 14 * S, 22 * S); g.fill(); g.stroke();
    g.fillStyle = '#1d1d1f'; g.fillText(o.name, bx + 7 * S, by + 16 * S);
  }
  g.font = 10 * S + 'px Arial, sans-serif'; var at = 'Esri, GEBCO, NOAA · position: VesselFinder'; var aw = g.measureText(at).width;
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(W - aw - 10 * S, H - 16 * S, aw + 10 * S, 16 * S); g.fillStyle = '#555'; g.fillText(at, W - aw - 5 * S, H - 5 * S);
  return c.toDataURL('image/jpeg', 0.85);
};`;

// Shared with vessel.js (vessel tracking, 2026-12-09).
export { frame, section, kv, f, gap, label, pill, page, json, tokenOk, kstDate, carrierEn, dayDiff, plural, fmtDate, stopConfirmMail,
  RED, INK, MUTED, LINE, SOFT, FONT, KEEP_DONE_DAYS, STOP_KEY_HOURS, PER_IP_DAY, MAX_CC };
