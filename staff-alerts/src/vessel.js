// Vessel tracking (2026-12-09): like MBL tracking, but follows one vessel (+ voyage) to a destination port.
// Requested from the homepage "모선 추적" panel (only @lxpantos.com addresses). Once a day the Claude
// tracker reads the vessel's schedule on the carrier's own website (vessel / voyage schedule page,
// not AIS sites) and posts the port calls here; this Worker mails the daily report and ends tracking
// when the carrier shows the vessel arrived at the destination port.
//
// Public (homepage, CORS):   POST /api/vsl       {vessel, voyage?, carrier, port, email, cc?, memo?, thread?}
//                            POST /api/vsl/stop  {vessel, email}  → mails a confirm link (/mbl/stop?k=…)
// Tracker (x-tracker-token): GET  /api/vsl/queue
//                            POST /api/vsl/<id>/report  {status, summary, voyage, eta, ata, calls[], sourceUrl}
// KV: "v:<id>" (kind "vsl"); stop keys share "sk:" with MBL tracking.
// Mails (2026-12-26): one conversation per tracking like MBL tracking — fixed subject, each mail replies to
// the previous one, earlier reports stacked below today's; optional uploaded Outlook mail (thread) to start from.

import { esc } from './mail.js';
import {
  CARRIERS, cors, frame, section, kv, f, gap, label, pill, json, tokenOk, kstDate, carrierEn, dayDiff, plural, fmtDate,
  stopConfirmMail, RED, INK, MUTED, LINE, SOFT, KEEP_DONE_DAYS, STOP_KEY_HOURS, PER_IP_DAY, MAX_CC,
  chainSend, normThread,
} from './mbl.js';

const MAIL_RE = /^[a-z0-9._%+-]+@lxpantos\.com$/;      // vessel tracking: LX Pantos staff only (user 2026-12-09)
const ACTIVE_LIMIT = 100;
const PER_EMAIL_LIMIT = 20;
const NOT_FOUND_STOP = 5;
const MAX_DAYS = 60;

const normVessel = (s) => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
const normVoy = (s) => String(s || '').toUpperCase().replace(/\s+/g, '').trim();
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const vname = (t) => [t.vessel, t.voyage].filter(Boolean).join(' ');

const put = (env, t, ttlDays) => env.BOOKINGS.put('v:' + t.id, JSON.stringify(t), ttlDays ? { expirationTtl: ttlDays * 86400 } : undefined);
async function listAll(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.BOOKINGS.list({ prefix: 'v:', cursor });
    const vals = await Promise.all(page.keys.map((k) => env.BOOKINGS.get(k.name, 'json')));
    out.push(...vals.filter(Boolean));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out;
}

const STATUS_EN = { en_route: 'En route', arrived: 'Arrived at destination', not_found: 'Not found', blocked: 'Carrier site unavailable today' };
const STATUS_COLOR = { en_route: '#1d5fc2', arrived: '#1f7a50', not_found: '#b8322a', blocked: '#6b665f' };
const STATUS_BG = { en_route: '#e3edfb', arrived: '#e2f3ea', not_found: '#fbe6e3', blocked: '#eeebe6' };

async function confirmMail(env, t) {
  const heading = 'Vessel tracking started';
  const sub = `We'll check the carrier's vessel schedule every morning (Korea time) and send you a daily report until the vessel arrives at ${esc(t.port)}. Each report is sent as a reply in this same mail conversation, with the earlier reports below it. Tracking then ends automatically.`;
  const body = section('Registration', kv([
      ['Vessel', esc(t.vessel)],
      t.voyage ? ['Voyage', esc(t.voyage)] : null,
      ['Carrier', esc(carrierEn(t.carrier))],
      ['Destination', esc(t.port)],
      t.memo ? ['Remark', esc(t.memo)] : null,
      ['To', esc(t.email)],
      (t.cc || []).length ? ['Cc', esc(t.cc.join(', '))] : null,
      t.thread ? ['Mail thread', esc('RE: ' + (t.thread.subject || '(no subject)'))] : null,
    ]));
  await chainSend(env, t, heading, sub, body, [], { date: kstDate() + ' start', when: kstStamp(), heading, sub: '', body });
}
const kstStamp = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

export async function vesselReportMail(env, t, r, prev) {
  // Trackings from before the chain (no history yet): yesterday's report goes under today's once.
  if (!(t.history || []).length && prev && prev.checkedAt) {
    const p = vesselParts(t, prev, null);
    t.history = [{ date: String(prev.checkedAt).slice(0, 10), when: prev.checkedAt, subject: 'Previous report', heading: p.heading, sub: p.sub, body: p.body }];
  }
  const p = vesselParts(t, r, prev);
  await chainSend(env, t, p.heading, p.sub, p.body, [], { date: kstDate(), when: r.checkedAt || kstStamp(), heading: p.heading, sub: p.sub, body: p.body });
}

function vesselParts(t, r, prev) {
  const first = t.first || {};
  const final = r.status === 'arrived';
  const stopped = !final && t.state !== 'active';
  const color = STATUS_COLOR[r.status] || RED;
  const shortD = (v) => esc(String(v).slice(5, 10).replace('-', '/'));

  // Destination ETA change vs the first report.
  let band = '';
  if (first.eta && r.eta && first.eta !== r.eta && !r.ata && !final) {
    const d = dayDiff(first.eta, r.eta);
    const what = d == null || d === 0 ? 'changed' : d > 0 ? `delayed ${plural(d, 'day')}` : `${plural(-d, 'day')} earlier`;
    band = `<div style="font-size:0;line-height:0;height:10px">&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#fbe6e3" style="background:#fbe6e3;border-left:4px solid #c0392b;padding:10px 14px;${f(15, '#c0392b', true, 'line-height:1.6')}">ETA ${esc(r.port || t.port)} ${what}&nbsp;&nbsp;<s style="color:#a59f95;font-weight:normal">${shortD(first.eta)}</s> &rarr; ${shortD(r.eta)}</td></tr></table>`;
  }
  const yest = prev && prev.status !== 'blocked' && prev.eta && r.eta && prev.eta !== r.eta ? `<br>yesterday ${esc(prev.eta)}` : '';
  const dest = `${gap(18)}<tr><td class="px" style="padding:0 28px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE}"><tr><td style="padding:18px 18px 16px">
${label('Destination')}<div style="${f(15, INK, true, 'line-height:1.35;margin:0 0 12px')}">${esc(r.port || t.port)}</div>
${label(r.ata ? 'Arrived' : 'ETA')}<div style="${f(22, r.ata ? '#1f7a50' : INK, true, 'line-height:1.2')}">${fmtDate(r.ata || r.eta)}</div>
<div style="${f(12, MUTED, false, 'margin-top:4px;line-height:1.5')}">${r.ata ? (r.byPassedTime ? '<span style="color:#1f7a50;font-weight:bold">Arrived</span> (scheduled time on the carrier schedule has passed)' : '<span style="color:#1f7a50;font-weight:bold">Actual</span>') : 'Estimated (carrier schedule)'}${first.eta && r.eta && first.eta !== r.eta && !r.ata ? ` · first reported <s style="color:#a59f95">${esc(first.eta)}</s>` : ''}${yest}</div>
</td></tr></table></td></tr>`;

  const calls = (r.calls || []).slice(0, 30);
  const destKey = String(r.port || t.port).toLowerCase().split(/[,(]/)[0].trim();
  const cell = (est, act) => act ? `<span style="color:#1f7a50;font-weight:bold">${esc(act)}</span>` : (est ? esc(est) : '-');
  const rot = calls.length ? section('Port rotation (carrier schedule)', `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE}">
<tr bgcolor="${SOFT}"><td style="padding:8px 12px;${f(11, MUTED, true)}">PORT</td><td style="padding:8px 12px;${f(11, MUTED, true)}">ARRIVAL</td><td style="padding:8px 12px;${f(11, MUTED, true)}">DEPARTURE</td></tr>
${calls.map((c) => { const isDest = destKey && String(c.port || '').toLowerCase().includes(destKey);
    return `<tr${isDest ? ' bgcolor="#fdf3e3"' : ''}><td style="padding:8px 12px;border-top:1px solid ${LINE};${f(13, INK, isDest)}">${esc(c.port || '')}${isDest ? ' &#9664;' : ''}</td><td style="padding:8px 12px;border-top:1px solid ${LINE};${f(13)}">${cell(c.eta, c.ata)}</td><td style="padding:8px 12px;border-top:1px solid ${LINE};${f(13)}">${cell(c.etd, c.atd)}</td></tr>`; }).join('')}
</table><div style="${f(11, MUTED, false, 'margin-top:6px')}">Green = actual (carrier shows the call as done). Others are the carrier's current estimates.</div>`) : '';

  const details = section('Vessel', kv([
    ['Vessel', esc(t.vessel)],
    (r.voyage || t.voyage) ? ['Voyage', esc(r.voyage || t.voyage)] : null,
    ['Carrier', esc(carrierEn(t.carrier))],
    t.memo ? ['Remark', esc(t.memo)] : null,
  ]));
  const endNote = final ? (r.byPassedTime ? `The scheduled arrival time at ${esc(r.port || t.port)} on the carrier's schedule has passed, so the vessel is treated as arrived. Tracking is now finished.` : `The carrier shows the vessel arrived at ${esc(r.port || t.port)}. Tracking is now finished.`)
    : stopped ? 'The carrier has not shown this vessel / voyage for several days, so tracking has ended. Please check the vessel name, voyage and carrier and register again.' : '';
  const body = `${gap(14)}<tr><td class="px" style="padding:0 28px">${pill(esc(STATUS_EN[r.status] || r.status), color, STATUS_BG[r.status] || '#fbe6e3')}${band}</td></tr>
${dest}${rot}${details}
${gap(8)}<tr><td class="px" style="padding:0 28px;${f(12, MUTED)}">Checked ${esc(r.checkedAt || '')} KST${r.sourceUrl ? ` · <a href="${esc(r.sourceUrl)}" style="color:${RED};text-decoration:none;font-weight:bold">Carrier page &rarr;</a>` : ''}</td></tr>
${endNote ? `${gap(14)}<tr><td class="px" style="padding:0 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${final ? '#e2f3ea' : SOFT}" style="padding:12px 16px;${f(13, final ? '#1f6b47' : INK)}">${endNote}</td></tr></table></td></tr>` : ''}
${gap(10)}<tr><td class="px" style="padding:0 28px;${f(11, MUTED)}">To stop: homepage → 모선 추적 → 추적 중단 요청.</td></tr>`;

  const moved = first.eta && r.eta && first.eta !== r.eta && !final ? (() => { const d = dayDiff(first.eta, r.eta); return d ? ` · ETA ${d > 0 ? `delayed ${plural(d, 'day')}` : `${plural(-d, 'day')} earlier`}` : ''; })() : '';
  const tag = final ? 'Arrived' : r.status === 'not_found' ? 'Not found' : r.status === 'blocked' ? 'Carrier site unavailable' : `ETA ${r.eta ? shortD(r.eta) : '-'}${moved}`;
  // Subject stays the same for the whole tracking; the day's status tag sits at the top of the mail.
  const day = String(r.checkedAt || kstDate()).slice(5, 10).replace('-', '/');
  const tagLine = `<div style="${f(12, MUTED, true, 'letter-spacing:.5px;margin:0 0 6px')}">${esc(tag)} · ${esc(day)}</div>`;
  return { heading: tagLine + esc(vname(t)), sub: r.summary ? esc(r.summary) : '', body };
}

export async function handleVessel(request, env, url) {
  if (!url.pathname.startsWith('/api/vsl')) return null;
  const c = cors(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });

  if (url.pathname === '/api/vsl' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const vessel = normVessel(b.vessel), voyage = normVoy(b.voyage), carrier = String(b.carrier || '');
    const port = clean(b.port, 60), memo = clean(b.memo, 300);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[A-Z0-9][A-Z0-9 .'\-]{1,39}$/.test(vessel)) return json({ error: '모선명을 확인해 주세요 (영문·숫자 2~40자).' }, 400, c);
    if (voyage && !/^[A-Z0-9\-\/.]{1,20}$/.test(voyage)) return json({ error: '항차를 확인해 주세요 (영문·숫자 20자 이내).' }, 400, c);
    if (!CARRIERS[carrier]) return json({ error: '선사를 선택해 주세요.' }, 400, c);
    if (port.length < 2) return json({ error: '도착항을 입력해 주세요 (예: Ho Chi Minh).' }, 400, c);
    if (!MAIL_RE.test(email)) return json({ error: '모선 추적 메일은 @lxpantos.com 주소만 가능합니다.' }, 400, c);
    const ccIn = (Array.isArray(b.cc) ? b.cc : String(b.cc || '').split(/[,;\s]+/)).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    const cc = [...new Set(ccIn)].filter((e) => e !== email);
    const bad = cc.filter((e) => !MAIL_RE.test(e));
    if (bad.length) return json({ error: `CC도 @lxpantos.com 주소만 가능합니다: ${bad.join(', ')}` }, 400, c);
    if (cc.length > MAX_CC) return json({ error: `CC는 ${MAX_CC}명까지 넣을 수 있습니다.` }, 400, c);
    const thread = normThread(b.thread);
    if (b.thread && !thread) return json({ error: '첨부한 메일에서 회신에 필요한 정보(Message-ID)를 읽지 못했습니다. 받은 메일을 다시 저장해 올리거나, 메일 없이 등록해 주세요.' }, 400, c);

    const ipKey = 'vrl:' + kstDate() + ':' + (request.headers.get('cf-connecting-ip') || 'local');
    const n = Number(await env.BOOKINGS.get(ipKey)) || 0;
    if (n >= PER_IP_DAY) return json({ error: '오늘 등록 가능 건수를 넘었습니다. 내일 다시 시도해 주세요.' }, 429, c);

    const all = (await listAll(env)).filter((t) => t.state === 'active');
    const dup = all.find((t) => t.vessel === vessel && t.voyage === voyage && t.email === email && t.port.toLowerCase() === port.toLowerCase());
    if (dup) {
      const merged = [...new Set([...(dup.cc || []), ...cc])].slice(0, MAX_CC);
      const relink = thread && (!dup.thread || dup.thread.messageId !== thread.messageId);
      const changed = relink || merged.length !== (dup.cc || []).length || (memo && memo !== dup.memo);
      if (relink) { dup.thread = thread; dup.chain = null; }   // next mail replies in the newly uploaded thread
      if (changed) { dup.cc = merged; if (memo) dup.memo = memo; await put(env, dup); }
      return json({ ok: true, already: true, id: dup.id, threaded: !!dup.thread, message: '이미 추적 중인 모선입니다.' }, 200, c);
    }
    if (all.length >= ACTIVE_LIMIT) return json({ error: '현재 추적 건수가 많아 잠시 후 다시 시도해 주세요.' }, 429, c);
    if (all.filter((t) => t.email === email).length >= PER_EMAIL_LIMIT) return json({ error: `한 사람당 ${PER_EMAIL_LIMIT}건까지 추적할 수 있습니다.` }, 429, c);
    const t = { id: crypto.randomUUID(), kind: 'vsl', vessel, voyage, carrier, port, memo, email, cc, thread, state: 'active',
      createdAt: new Date().toISOString(), lastReport: null, notFound: 0, reports: 0 };
    await put(env, t);
    await env.BOOKINGS.put(ipKey, String(n + 1), { expirationTtl: 2 * 86400 });
    try { await confirmMail(env, t); await put(env, t); } catch (e) { console.error('vsl confirm mail', e); }
    return json({ ok: true, id: t.id, threaded: !!thread }, 201, c);
  }

  // Stop request: same confirm-mail + button flow as MBL tracking (page handled at /mbl/stop).
  if (url.pathname === '/api/vsl/stop' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const vessel = normVessel(b.vessel), email = String(b.email || '').trim().toLowerCase();
    if (vessel.length < 2) return json({ error: '모선명을 입력해 주세요.' }, 400, c);
    if (!MAIL_RE.test(email)) return json({ error: '메일은 @lxpantos.com 주소만 가능합니다.' }, 400, c);
    const ipKey = 'vsr:' + kstDate() + ':' + (request.headers.get('cf-connecting-ip') || 'local');
    const n = Number(await env.BOOKINGS.get(ipKey)) || 0;
    if (n >= PER_IP_DAY) return json({ error: '오늘 요청 가능 건수를 넘었습니다. 내일 다시 시도해 주세요.' }, 429, c);
    await env.BOOKINGS.put(ipKey, String(n + 1), { expirationTtl: 2 * 86400 });
    const hits = (await listAll(env)).filter((t) => t.state === 'active' && t.vessel === vessel && (t.email === email || (t.cc || []).includes(email)));
    if (hits.length) {
      const key = [...crypto.getRandomValues(new Uint8Array(20))].map((x) => x.toString(16).padStart(2, '0')).join('');
      const lbl = 'Vessel ' + (hits.length === 1 ? vname(hits[0]) : vessel);
      await env.BOOKINGS.put('sk:' + key, JSON.stringify({ kind: 'vsl', label: lbl, email, ids: hits.map((t) => t.id) }), { expirationTtl: STOP_KEY_HOURS * 3600 });
      const owner = hits.some((t) => t.email === email);
      try { await stopConfirmMail(env, email, lbl, owner, `${new URL(request.url).origin}/mbl/stop?k=${key}`); } catch (e) { console.error('vsl stop mail', e); }
    }
    return json({ ok: true, message: '등록된 메일이면 확인 메일을 보냈습니다. 메일 안의 버튼을 눌러야 중단됩니다 (48시간 안).' }, 200, c);
  }

  // ----- tracker -----
  if (url.pathname === '/api/vsl/queue' && request.method === 'GET') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const now = Date.now();
    const list = [];
    for (const t of await listAll(env)) {
      if (t.state !== 'active') continue;
      if (now - Date.parse(t.createdAt) > MAX_DAYS * 86400e3) { t.state = 'expired'; await put(env, t, KEEP_DONE_DAYS); continue; }
      list.push({ id: t.id, vessel: t.vessel, voyage: t.voyage, carrier: t.carrier, port: t.port, createdAt: t.createdAt, last: t.lastReport, reportedToday: t.lastReportDate === kstDate() });
    }
    list.sort((a, b) => a.carrier.localeCompare(b.carrier) || a.vessel.localeCompare(b.vessel));
    return json({ today: kstDate(), count: list.length, items: list });
  }
  if (url.pathname === '/api/vsl/admin/list' && request.method === 'GET') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const list = (await listAll(env)).map((t) => ({ id: t.id, vessel: t.vessel, voyage: t.voyage, carrier: t.carrier, port: t.port, email: t.email, cc: t.cc || [], state: t.state, createdAt: t.createdAt, thread: t.thread ? t.thread.subject || '(no subject)' : '' }));
    return json({ count: list.length, items: list });
  }

  const rep = /^\/api\/vsl\/([0-9a-f-]{36})\/report$/.exec(url.pathname);
  if (rep && request.method === 'POST') {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    const t = await env.BOOKINGS.get('v:' + rep[1], 'json');
    if (!t) return json({ error: 'not found' }, 404);
    if (t.state !== 'active') return json({ ok: true, skipped: 'not active', state: t.state });
    if (t.lastReportDate === kstDate()) return json({ ok: true, skipped: 'already reported today' });
    const b = await request.json().catch(() => ({}));
    const status = String(b.status || '');
    if (!STATUS_EN[status]) return json({ error: 'status must be one of ' + Object.keys(STATUS_EN).join(', ') }, 400);
    const s = (v, n = 80) => (v == null ? '' : String(v).slice(0, n));
    const r = {
      status, summary: s(b.summary, 200), voyage: s(b.voyage, 30), port: s(b.port || t.port, 80),
      eta: s(b.eta, 20), ata: s(b.ata, 20),
      calls: (Array.isArray(b.calls) ? b.calls : []).slice(0, 30).map((x) => ({ port: s(x.port), eta: s(x.eta, 20), etd: s(x.etd, 20), ata: s(x.ata, 20), atd: s(x.atd, 20) })),
      sourceUrl: /^https:\/\//.test(b.sourceUrl || '') ? s(b.sourceUrl, 300) : '',
      checkedAt: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '),
    };
    // Arrival at the destination ends tracking (user 2026-12-09 "지정한 항구에 도착하면 메일 중단").
    // Some carriers (e.g. Maersk vessel schedule) never mark a call as actual: if the destination
    // arrival time on the carrier schedule is already 12 h in the past, treat the vessel as arrived.
    if (r.status === 'en_route' && !r.ata && r.eta) {
      const etaMs = Date.parse(r.eta.length > 10 ? r.eta.replace(' ', 'T') + ':00+09:00' : r.eta + 'T23:59:00+09:00');
      if (!isNaN(etaMs) && Date.now() - etaMs > 12 * 3600e3) { r.status = 'arrived'; r.ata = r.eta; r.byPassedTime = true; }
    }
    const prev = t.lastReport;
    t.notFound = r.status === 'not_found' ? (t.notFound || 0) + 1 : 0;
    if (r.status === 'arrived') { t.state = 'arrived'; t.arrivedAt = new Date().toISOString(); }
    else if (t.notFound >= NOT_FOUND_STOP) t.state = 'not_found';
    t.first = t.first || {};
    if (!t.first.eta && r.eta) t.first.eta = r.eta;
    t.lastReport = r; t.lastReportDate = kstDate(); t.reports = (t.reports || 0) + 1;
    const quiet = status === 'blocked' && prev && prev.status === 'blocked';
    if (!quiet) await vesselReportMail(env, t, r, prev);
    await put(env, t, t.state === 'active' ? undefined : KEEP_DONE_DAYS);
    return json({ ok: true, mailed: !quiet, state: t.state });
  }
  return null;
}
