// KT&G pre-shipment vessel tracking (2026-12-30): staff upload an Excel list on the staff page; the daily
// Claude tracker registers the rows, reads each vessel's schedule on the carrier's own site and reports here.
// Changes (ETD / ETA day, voyage, port omitted, not found) go into one notice mail after the Google Sheet is
// updated; tracking ends when the vessel leaves the loading port (POL).
//
// Staff (signed in):         GET /api/ktg, POST /api/ktg/uploads, PUT /api/ktg/team {emails}, POST /api/ktg/<id>/stop
// Tracker (x-tracker-token): GET /api/ktg/queue → {today, uploads, items, carriers}, GET /api/ktg/uploads/<id>/file
//   POST /api/ktg/uploads/<id>/process {rows:[{row, vessel, voyage?, carrier, pol? (Busan), pod?, bookingNo?, bl?, cntr?, cutoff?, yard?, bonded?, etd?, eta?, memo?}], skipped:[{row, vessel, reason}]}
//   POST /api/ktg/rows {rows} → same rows, read from the Google Sheet
//   POST /api/ktg/notify {sheetUrl} → one "sheet updated" mail with the news since the last one
//   POST /api/ktg/<id>/report {status, voyage?, etd?, atd?, eta?, summary?, sourceUrl?}
// KV: "k:<id>" trackings, "kup:<id>" / "kupf:<id>" waiting uploads, "kn:<id>" news not mailed yet, "kteam" PIC list.

import { esc, sendMail } from './mail.js';
import { CARRIERS, json, tokenOk, kstDate, dayDiff, frame, section, f, gap, RED, INK, KEEP_DONE_DAYS } from './mbl.js';

const UPLOAD_MAX = 5 * 1024 * 1024;
// KT&G only: not in CARRIERS, which is also the homepage's MBL dropdown and has no tracking method for these.
const KTG_CARRIERS = [...Object.keys(CARRIERS), 'TS LINE', 'INTERASIA', 'ESL', 'COSCO', '두우'];
const NOT_FOUND_STOP = 5;
const BLOCKED_WARN = 3;   // days in a row without a readable schedule before people are told
const MAX_DAYS = 120;
const STATUS = { scheduled: '선적 전', departed: '출항', omitted: '선적항 스킵', not_found: '스케줄 조회 안 됨', blocked: '선사 사이트 확인 불가' };

const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const up = (v, n) => clip(v, n).toUpperCase();
const date = (v) => (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(clip(v, 16)) ? clip(v, 16) : '');
const vname = (t) => [t.vessel, t.voyage].filter(Boolean).join(' ');
const keyOf = (t) => [t.vessel, t.voyage, t.pol, t.pod].map((x) => String(x || '').toUpperCase().replace(/\s+/g, '')).join('|');
const stamp = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

async function listKv(env, prefix) {
  const out = [];
  let cursor;
  do {
    const p = await env.BOOKINGS.list({ prefix, cursor });
    out.push(...(await Promise.all(p.keys.map((k) => env.BOOKINGS.get(k.name, 'json')))).filter(Boolean));
    cursor = p.list_complete ? null : p.cursor;
  } while (cursor);
  return out;
}
const put = (env, t) => env.BOOKINGS.put('k:' + t.id, JSON.stringify(t), t.state === 'active' ? undefined : { expirationTtl: KEEP_DONE_DAYS * 86400 });
const team = async (env) => (await env.BOOKINGS.get('kteam', 'json'))?.emails || [];

// Applies one day's reading to a tracking; returns the lines to mail ([] = nothing new, no mail).
// Compared with the last schedule that could be read, so a blocked day in between hides nothing.
export function applyReport(t, r, now = Date.now()) {
  const notes = [];
  if (r.status === 'scheduled' && !r.atd && r.etd) {
    // Carriers that never mark actuals: the scheduled departure passed 12 h ago.
    const ms = Date.parse(r.etd.length > 10 ? r.etd.replace(' ', 'T') + ':00+09:00' : r.etd + 'T23:59:00+09:00');
    if (now - ms > 12 * 3600e3) { r.status = 'departed'; r.byPassedTime = true; }
  }
  const good = r.status === 'scheduled' || r.status === 'departed';
  const base = t.good || { etd: t.fileEtd, eta: t.fileEta, voyage: t.voyage };
  t.blocked = r.status === 'blocked' ? (t.blocked || 0) + 1 : 0;
  t.notFound = r.status === 'not_found' ? (t.notFound || 0) + 1 : r.status === 'blocked' ? t.notFound || 0 : 0;
  if (good) {
    const from = r.status === 'departed' && r.atd ? r.atd : r.etd;
    for (const [name, was, is] of [['ETD', base.etd, from], ['ETA', base.eta, r.eta]]) {
      const d = was && is ? dayDiff(was, is) : 0;
      if (d) notes.push(`${name} ${Math.abs(d)}일 ${d > 0 ? '지연' : '앞당겨짐'}: ${String(was).slice(5, 10).replace('-', '/')} → ${String(is).slice(5, 10).replace('-', '/')}`);
    }
    const v = (x) => String(x || '').toUpperCase().replace(/\s+/g, '');
    if (r.voyage && base.voyage && v(r.voyage) !== v(base.voyage)) notes.push(`항차 변경: ${base.voyage} → ${r.voyage}`);
    if (t.last?.status === 'omitted') notes.push(`${t.pol} 기항이 스케줄에 다시 나타났습니다`);
    t.first = { etd: t.first?.etd || t.fileEtd || r.etd || '', eta: t.first?.eta || t.fileEta || r.eta || '' };
    t.good = { etd: from || base.etd || '', eta: r.eta || base.eta || '', voyage: r.voyage || base.voyage || '' };
  }
  if (r.status === 'departed') { t.state = 'departed'; notes.push(r.byPassedTime ? `${t.pol} 출항 예정 시각이 지나 출항으로 처리했습니다. 추적을 마칩니다` : `${t.pol} 출항이 확인되었습니다. 추적을 마칩니다`); }
  if (r.status === 'omitted' && t.last?.status !== 'omitted') notes.push(`선사 스케줄에서 ${t.pol} 기항이 빠졌습니다 (스킵 가능성)`);
  if (t.notFound >= NOT_FOUND_STOP) { t.state = 'not_found'; notes.push(`${NOT_FOUND_STOP}일 연속 조회되지 않아 추적을 마칩니다. 모선명·항차·선사를 확인해 다시 올려 주세요`); }
  else if (r.status === 'not_found' && t.notFound === 1) notes.push('선사 스케줄에서 이 모선·항차를 찾지 못했습니다. 모선명·항차를 확인해 주세요');
  if (t.blocked === BLOCKED_WARN) notes.push(`${BLOCKED_WARN}일 연속 선사 사이트를 확인하지 못했습니다. 선사에 직접 확인해 주세요`);
  t.last = r;
  return notes;
}

// News waits in "kn:<id>" until the daily task has updated the Google Sheet; then one mail tells everyone
// (2026-12-31 user: "구글시트를 업데이트 하고 업데이트 되었다고 메일만").
const addNews = (env, n) => { const id = crypto.randomUUID(); return env.BOOKINGS.put('kn:' + id, JSON.stringify({ id, ...n }), { expirationTtl: 30 * 86400 }); };

async function notify(env, sheetUrl) {
  const news = await listKv(env, 'kn:');
  if (!news.length) return json({ ok: true, mailed: false });
  const added = news.reduce((n, x) => n + (x.added || 0), 0);
  const changes = news.flatMap((x) => x.changes || []), errors = news.flatMap((x) => x.errors || []);
  if (added || changes.length || errors.length) {
    const pics = await team(env), by = [...new Set(news.map((x) => x.by).filter(Boolean))];
    const to = by.length ? by : pics, cc = pics.filter((e) => !to.includes(e));
    if (!to.length) return json({ ok: true, mailed: false, reason: 'no PIC saved on the staff page' });   // news stays
    const lines = (rows) => `<div style="${f(13, INK, false, 'line-height:1.8')}">${rows.map(esc).join('<br>')}</div>`;
    const html = frame('KT&amp;G 구글 시트가 업데이트되었습니다', `새 부킹 ${added}건 · 일정 변경 ${changes.length}건`,
      `${gap(16)}<tr><td class="px" style="padding:0 28px"><a href="${esc(sheetUrl)}" style="${f(15, RED, true)}">구글 시트 열기 &rarr;</a></td></tr>`
      + (changes.length ? section('일정 변경', lines(changes)) : '') + (errors.length ? section('등록 안 됨', lines(errors)) : ''), '', 'KT&amp;G PRE-SHIPMENT');
    await sendMail(env, to, `[LX Pantos] KT&G 구글 시트 업데이트 — 새 부킹 ${added}건, 일정 변경 ${changes.length}건`, html, cc);
  }
  for (const x of news) await env.BOOKINGS.delete('kn:' + x.id);
  return json({ ok: true, mailed: !!(added || changes.length || errors.length), added, changes: changes.length, errors: errors.length });
}

export async function handleKtg(request, env, url, { user, cleanEmails }) {
  const p = url.pathname, m = request.method;
  // ----- tracker -----
  if (p === '/api/ktg/queue' || p === '/api/ktg/notify' || p === '/api/ktg/rows' || /^\/api\/ktg\/uploads\/./.test(p) || /\/report$/.test(p)) {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    if (p === '/api/ktg/queue' && m === 'GET') {
      const items = [], all = await listKv(env, 'k:');
      for (const t of all) {
        if (t.state !== 'active') continue;
        if (Date.now() - Date.parse(t.createdAt) > MAX_DAYS * 864e5) { t.state = 'expired'; await put(env, t); continue; }
        items.push({ id: t.id, vessel: t.vessel, voyage: t.good?.voyage || t.voyage, carrier: t.carrier, pol: t.pol, pod: t.pod, etd: t.good?.etd || t.fileEtd, eta: t.good?.eta || t.fileEta, last: t.last, reportedToday: t.lastDate === kstDate() });
      }
      return json({ today: kstDate(), uploads: await listKv(env, 'kup:'), items, sheet: sheetRows(all), carriers: KTG_CARRIERS });
    }
    // Rows staff typed straight into the Google Sheet, sent on every run. Bad rows are only returned (the task
    // writes the reason next to the row), or the same error would be mailed twice a day.
    if (p === '/api/ktg/rows' && m === 'POST') {
      const b = await request.json().catch(() => null);
      if (!Array.isArray(b?.rows)) return json({ error: 'rows[] is required' }, 400);
      const errors = [];
      const { changed, added, repeated, moved } = mergeRows(await listKv(env, 'k:'), b.rows.slice(0, 1000), '', errors);
      for (const t of changed) await put(env, t);
      if (added || moved.length) await addNews(env, { by: '', added, changes: moved.map((x) => `모선 변경 ${x}`) });
      return json({ ok: true, added, repeated, moved, errors });
    }
    if (p === '/api/ktg/notify' && m === 'POST') {
      const { sheetUrl } = (await request.json().catch(() => null)) || {};
      if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(sheetUrl || '')) return json({ error: 'sheetUrl must be a Google Sheets link' }, 400);
      return notify(env, sheetUrl);
    }
    const u = /^\/api\/ktg\/uploads\/([0-9a-f-]{36})\/(file|process)$/.exec(p);
    if (u) {
      const rec = await env.BOOKINGS.get('kup:' + u[1], 'json');
      if (!rec) return json({ error: 'not found' }, 404);
      if (u[2] === 'file' && m === 'GET') {
        const bytes = await env.BOOKINGS.get('kupf:' + rec.id, 'arrayBuffer');
        return bytes ? new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }) : json({ error: 'file gone' }, 410);
      }
      if (u[2] === 'process' && m === 'POST') return processUpload(env, rec, await request.json().catch(() => null));
    }
    const rep = /^\/api\/ktg\/([0-9a-f-]{36})\/report$/.exec(p);
    if (rep && m === 'POST') {
      const t = await env.BOOKINGS.get('k:' + rep[1], 'json');
      if (!t) return json({ error: 'not found' }, 404);
      if (t.state !== 'active') return json({ ok: true, skipped: 'not active', state: t.state });
      if (t.lastDate === kstDate()) return json({ ok: true, skipped: 'already reported today' });
      const b = await request.json().catch(() => ({}));
      if (!Object.hasOwn(STATUS, b.status)) return json({ error: 'status must be one of ' + Object.keys(STATUS).join(', ') }, 400);
      const r = { status: b.status, voyage: up(b.voyage, 20), etd: date(b.etd), atd: date(b.atd), eta: date(b.eta), summary: clip(b.summary, 200),
        sourceUrl: /^https:\/\//.test(b.sourceUrl || '') ? clip(b.sourceUrl, 300) : '', checkedAt: stamp() };
      if (r.status === 'scheduled' && !r.etd) return json({ error: 'etd (YYYY-MM-DD or YYYY-MM-DD HH:MM) is required for scheduled' }, 400);
      const notes = applyReport(t, r);
      t.lastDate = kstDate();
      if (notes.length) await addNews(env, { by: t.email, changes: [`${vname(t)}: ${notes.join(' / ')}`] });
      await put(env, t);
      return json({ ok: true, notes, state: t.state });
    }
    return json({ error: 'not found' }, 404);
  }

  // ----- staff -----
  if (!user) return json({ error: 'login' }, 401);
  if (p === '/api/ktg' && m === 'GET') {
    const [items, ups, emails] = await Promise.all([listKv(env, 'k:'), listKv(env, 'kup:'), team(env)]);
    return json({ emails, uploads: ups.map((x) => ({ name: x.name, by: x.by, at: x.at })), items: items.map((t) => ({
      id: t.id, vessel: t.vessel, voyage: t.good?.voyage || t.voyage, carrier: t.carrier, pol: t.pol, pod: t.pod, refs: t.refs, by: t.email, state: t.state,
      firstEtd: t.first?.etd || t.fileEtd, etd: t.good?.etd || t.fileEtd, eta: t.good?.eta || t.fileEta, status: t.last ? STATUS[t.last.status] : '첫 확인 전', checkedAt: t.last?.checkedAt || '',
      delay: t.first?.etd && t.good?.etd ? dayDiff(t.first.etd, t.good.etd) : null }))
      .sort((a, b) => (a.state === 'active' ? 0 : 1) - (b.state === 'active' ? 0 : 1) || String(a.etd || '9').localeCompare(String(b.etd || '9'))) });
  }
  if (p === '/api/ktg/team' && m === 'PUT') {
    const { emails, bad } = cleanEmails((await request.json().catch(() => ({}))).emails, null, env);
    if (bad.length) return json({ error: `@${env.ALLOWED_DOMAIN} 주소만 가능합니다: ${bad.join(', ')}` }, 400);
    if (emails.length > 10) return json({ error: '담당자는 10명까지 넣을 수 있습니다.' }, 400);
    await env.BOOKINGS.put('kteam', JSON.stringify({ emails, updatedBy: user, updatedAt: new Date().toISOString() }));
    return json({ emails });
  }
  if (p === '/api/ktg/uploads' && m === 'POST') {
    let name = request.headers.get('x-filename') || '';
    try { name = decodeURIComponent(name); } catch { /* keep as sent */ }
    name = clip(name, 120);
    if (!/\.(xlsx|xls|csv)$/i.test(name)) return json({ error: '엑셀 파일(.xlsx, .xls, .csv)만 올릴 수 있습니다.' }, 400);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return json({ error: '빈 파일입니다.' }, 400);
    if (bytes.byteLength > UPLOAD_MAX) return json({ error: '파일이 5MB보다 큽니다.' }, 400);
    if ((await listKv(env, 'kup:')).length >= 20) return json({ error: '대기 중인 파일이 많습니다. 다음 처리 후 다시 올려 주세요.' }, 429);
    const rec = { id: crypto.randomUUID(), name, size: bytes.byteLength, by: user, at: new Date().toISOString() };
    await env.BOOKINGS.put('kupf:' + rec.id, bytes, { expirationTtl: 30 * 86400 });
    await env.BOOKINGS.put('kup:' + rec.id, JSON.stringify(rec), { expirationTtl: 30 * 86400 });
    return json({ ok: true, id: rec.id }, 201);
  }
  const stop = /^\/api\/ktg\/([0-9a-f-]{36})\/stop$/.exec(p);
  if (stop && m === 'POST') {
    const t = await env.BOOKINGS.get('k:' + stop[1], 'json');
    if (!t) return json({ error: 'not found' }, 404);
    if (t.state === 'active') { t.state = 'stopped'; t.stoppedBy = user; await put(env, t); }
    return json({ ok: true });
  }
  return json({ error: 'not found' }, 404);
}

// Staff upload the running list again and again: a booking number already registered (by anyone, also on a
// vessel that has sailed) is left alone, a new one is added, one that now names another vessel is moved.
export function mergeRows(all, rows, by, errors, now = Date.now()) {
  const flat = (x) => String(x || '').toUpperCase().replace(/\s+/g, '');
  const known = new Map();
  for (const t of all) for (const r of t.refs) if (r.bookingNo) known.set(flat(r.bookingNo), { t, r });
  const vessels = new Set(), changed = new Set(), fresh = new Set(), moved = [];
  let added = 0, repeated = 0;
  for (const x of rows) {
    const err = (reason) => errors.push({ row: Number(x.row) || 0, vessel: clip(x.vessel, 40), reason });
    const n = { vessel: up(x.vessel, 40), voyage: up(x.voyage, 20).replace(/\s+/g, ''), pol: clip(x.pol, 60) || 'Busan', pod: clip(x.pod, 60) };
    if (!/^[A-Z0-9][A-Z0-9 .'\-]{1,39}$/.test(n.vessel) || !/[A-Z]/.test(n.vessel)) { err('모선명을 확인해 주세요'); continue; }
    if (!KTG_CARRIERS.includes(x.carrier)) { err('선사를 확인해 주세요'); continue; }
    const ref = { bookingNo: clip(x.bookingNo, 40), bl: clip(x.bl, 40), memo: clip(x.memo, 80), cntr: clip(x.cntr, 80), cutoff: clip(x.cutoff, 40), yard: clip(x.yard, 60), bonded: clip(x.bonded, 40) };
    const id = flat(ref.bookingNo), old = id && known.get(id);
    if (old) {
      const sameVessel = flat(old.t.vessel) === flat(n.vessel) && old.t.carrier === x.carrier
        && (!n.voyage || [old.t.voyage, old.t.good?.voyage].some((v) => flat(v) === n.voyage));
      if (sameVessel) {
        // The same booking on several rows of one file = several containers.
        if (fresh.has(id)) { if (ref.cntr && !old.r.cntr.split(', ').includes(ref.cntr)) old.r.cntr = [old.r.cntr, ref.cntr].filter(Boolean).join(', '); }
        else repeated++;
        continue;
      }
      if (fresh.has(id)) { err(`부킹 ${ref.bookingNo}이(가) 한 파일에 다른 모선으로 두 번 있습니다`); continue; }
    }
    const etd = date(x.etd);
    if (!old && etd && dayDiff(etd, new Date(now).toISOString()) > 14) { err('ETD가 2주 넘게 지났습니다'); continue; }
    let t = all.find((k) => k.state === 'active' && k.email === by && k.carrier === x.carrier && keyOf(k) === keyOf(n));
    if (!t) { t = { id: crypto.randomUUID(), kind: 'ktg', ...n, carrier: x.carrier, email: by, refs: [], fileEtd: etd, fileEta: date(x.eta), state: 'active', createdAt: new Date().toISOString() }; all.push(t); }
    if (old) {
      old.t.refs = old.t.refs.filter((r) => r !== old.r);
      if (!old.t.refs.length && old.t.state === 'active') old.t.state = 'stopped';
      changed.add(old.t);
      moved.push(`${ref.bookingNo}: ${vname(old.t)} → ${vname(n)}`);
    } else if (id || !t.refs.some((r) => r.bl === ref.bl && r.memo === ref.memo && !r.bookingNo)) added++;
    else { repeated++; continue; }
    t.refs.push(ref);
    if (id) { known.set(id, { t, r: ref }); fresh.add(id); }
    vessels.add(t); changed.add(t);
  }
  return { vessels: [...vessels], changed: [...changed], added, repeated, moved };
}

// One line per booking for the KT&G Google Sheet: the ten columns as registered, then Revised ETD, Revised ETA
// (what the carrier shows now, '' until read) and the tracking status. The daily task copies them there.
const statusText = (t) => (t.state === 'departed' ? '출항 완료' : t.state !== 'active' ? '추적 종료'
  : !t.last ? '첫 확인 전' : `${STATUS[t.last.status]} (${t.last.checkedAt} 확인)`)
  + (t.good?.voyage && t.voyage && t.good.voyage.replace(/\s+/g, '') !== t.voyage ? ` · 항차 ${t.good.voyage}` : '');
export const sheetRows = (all) => all.flatMap((t) => t.refs.filter((r) => r.bookingNo).map((r) => [r.bookingNo, r.cntr || '',
  [t.vessel, t.voyage].filter(Boolean).join(' / '), t.pod, r.cutoff || '', t.fileEtd || '', t.fileEta || '', t.carrier, r.yard || '', r.bonded || '',
  t.good?.etd || '', t.good?.eta || '', statusText(t)]));

async function processUpload(env, u, body) {
  if (!body || !Array.isArray(body.rows)) return json({ error: 'rows[] is required' }, 400);
  const errors = (Array.isArray(body.skipped) ? body.skipped : []).slice(0, 300).map((x) => ({ row: Number(x.row) || 0, vessel: clip(x.vessel, 40), reason: clip(x.reason, 120) }));
  const all = await listKv(env, 'k:');
  const { vessels, changed, added, repeated, moved } = mergeRows(all, body.rows.slice(0, 1000), u.by, errors);
  for (const t of changed) await put(env, t);
  if (added || moved.length || errors.length) await addNews(env, { by: u.by, added, changes: moved.map((x) => `모선 변경 ${x}`), errors: errors.map((e) => `${u.name} ${e.row}행 ${e.vessel}: ${e.reason}`) });
  // Record first, bytes second: once the record is gone a retry gets 404 and can't register twice.
  await env.BOOKINGS.delete('kup:' + u.id);
  await env.BOOKINGS.delete('kupf:' + u.id);
  return json({ ok: true, added, repeated, moved, vessels: vessels.map((t) => ({ id: t.id, vessel: vname(t), refs: t.refs.length })), errors });
}
