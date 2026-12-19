// Staff-only booking vessel alerts: staff upload a booking list (Excel) for a customer; a Claude task
// registers the rows Mon/Wed/Fri; the daily cron compares each booking with the homepage's schedule data
// and mails the uploader + the ticked HQ PICs when another sailing on the route arrives earlier.
// - /api/* needs a signed-in, admin-approved account: employee no. + password (see auth.js).
// - Bookings live in KV (never in the public GitHub repo).
// - Also serves MBL / vessel arrival tracking (mbl.js, vessel.js) for the homepage forms (separate feature).

import page from './page.html';
import { evaluate, todayKST } from './logic.js';
import { alertMail, sendMail, esc } from './mail.js';
import { handleMbl, tokenOk } from './mbl.js';
import { handleVessel } from './vessel.js';
import { handleMarket } from './market.js';
import { handleAuth, loginWithEmpno, accountSession, isAdmin } from './auth.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const ROUTE_RE = /^[a-z]{5}_[a-z]{5}$/;
// Booker's office country -> POL country code in routeIds (vnsgn_..., idjkt_...).
export const COUNTRIES = { vn: 'Vietnam', id: 'Indonesia', cn: 'China', hk: 'Hong Kong', tw: 'Taiwan', kr: 'Korea' };
export const CUSTOMERS = ['SAE-A', 'HANSOLL', 'YAKJIN', 'SHINWON', 'HANSAE', 'SSTS', 'NOBRAND', 'F&F'];

// ---------- auth: employee number ----------
// Everyone signs in with their employee number alone. The STAFF_PASSWORDS secret
// is {"e-mail": "employee no."}; the number picks the e-mail. Signing in sets
// an HMAC-signed cookie valid for a year, tied to that e-mail. The number is
// part of what is signed, so changing someone's number logs them out.
const COOKIE = 'lxstaff';
const YEAR = 365 * 86400;
const enc = new TextEncoder();

async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function employeeNos(env) {
  try { return JSON.parse(env.STAFF_PASSWORDS || '{}'); } catch { return {}; }
}

// shortcut: overseas staff have no employee number yet, so they type their
// e-mail plus the shared STAFF_PASSWORD; drop this once their numbers are in.
const passwordFor = (env, email) => (employeeNos(env)[email] ? '' : String(env.STAFF_PASSWORD || ''));

const sessionSig = (env, exp, email) => hmac(env, `v2.${exp}.${email}.${passwordFor(env, email)}`);

// Returns the signed-in e-mail, or null.
async function signedIn(request, env) {
  if (!env.SESSION_SECRET) return null;
  const acct = await accountSession(request, env);
  if (acct) return acct.email;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([\\w-]+)\\.([^;\\s]+)`).exec(request.headers.get('cookie') || '');
  if (!m || Number(m[1]) * 1000 < Date.now()) return null;
  const email = decodeURIComponent(m[3]);
  if (!passwordFor(env, email)) return null;
  return safeEqual(m[2], await sessionSig(env, m[1], email)) ? email : null;
}

async function login(request, env) {
  // 5 wrong passwords from one IP -> locked for an hour.
  const rlKey = 'rl:' + (request.headers.get('cf-connecting-ip') || 'local');
  const fails = Number(await env.BOOKINGS.get(rlKey)) || 0;
  if (fails >= 5) return json({ error: 'Too many attempts. Please try again in an hour.' }, 429);
  const body = await request.json().catch(() => ({}));
  const given = String(body.password || '').trim();
  let email = String(body.email || '').trim().toLowerCase();
  // Overseas staff type just their name (the part before @).
  if (email && !email.includes('@')) email += '@' + env.ALLOWED_DOMAIN.toLowerCase();
  // Employee no. + password (approved accounts, see auth.js).
  if (body.empno) return loginWithEmpno(request, env, body);
  // Overseas (temporary): name on an overseas booker list + the shared password.
  if (!email || employeeNos(env)[email] || (await countryOf(env, email)) === 'kr') email = '';
  const pw = email && passwordFor(env, email);
  if (!pw || !safeEqual(given, pw)) {
    await env.BOOKINGS.put(rlKey, String(fails + 1), { expirationTtl: 3600 });
    return json({ error: body.email ? 'Wrong name or password.' : 'Wrong employee number.' }, 401);
  }
  const exp = Math.floor(Date.now() / 1000) + YEAR;
  return new Response(JSON.stringify({ ok: true, email }), { headers: {
    'content-type': 'application/json; charset=utf-8',
    'set-cookie': `${COOKIE}=${exp}.${await sessionSig(env, exp, email)}.${encodeURIComponent(email)}; Max-Age=${YEAR}; Path=/; HttpOnly; Secure; SameSite=Lax`,
  } });
}

const logout = () => new Response(JSON.stringify({ ok: true }), { headers: {
  'content-type': 'application/json; charset=utf-8',
  'set-cookie': `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`,
} });

const inDomain = (email, env) => email.endsWith('@' + env.ALLOWED_DOMAIN.toLowerCase());

// ---------- schedule data (the homepage's published JSON) ----------
async function getData(env, name) {
  const res = await fetch(`${env.DATA_BASE}/${name}.json`, { cf: { cacheTtl: 300 } });
  if (!res.ok) throw new Error(`data ${name}: ${res.status}`);
  return res.json();
}

async function routeLabels(env) {
  const meta = await getData(env, 'route_meta');
  return Object.fromEntries(meta.map((m) => [m.routeId, m.label]));
}

// ---------- bookings (KV) ----------
async function listBookings(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.BOOKINGS.list({ prefix: 'b:', cursor });
    const vals = await Promise.all(page.keys.map((k) => env.BOOKINGS.get(k.name, 'json')));
    out.push(...vals.filter(Boolean));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

const putBooking = (env, b, ttlDays) => env.BOOKINGS.put('b:' + b.id, JSON.stringify(b),
  ttlDays ? { expirationTtl: ttlDays * 86400 } : undefined);

function cleanEmails(input, user, env) {
  const list = (Array.isArray(input) ? input : String(input || '').split(/[,;\s]+/))
    .map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  const all = [...new Set(user ? [user, ...list] : list)];
  const bad = all.filter((e) => !/^[^@\s]+@[^@\s]+$/.test(e) || !inDomain(e, env));
  return { emails: all, bad };
}

// HQ ops staff per customer, edited on the page; the ones ticked at upload get that file's alerts.
// Starting lists; once someone saves a team on the page, that version wins.
const DEFAULT_TEAMS = {
  'SAE-A': ['miae.nam@lxpantos.com', 'yj.choi@lxpantos.com'],
  HANSOLL: ['yj.choi@lxpantos.com'],
  YAKJIN: ['dahye.park@lxpantos.com'],
  SHINWON: ['dahye.park@lxpantos.com'],
  HANSAE: ['yj.choi@lxpantos.com', 'juri.oh@lxpantos.com'],
  SSTS: ['juri.oh@lxpantos.com'],
  NOBRAND: [],
  'F&F': ['juri.oh@lxpantos.com'],
};

async function getTeams(env) {
  const vals = await Promise.all(CUSTOMERS.map((c) => env.BOOKINGS.get('team:' + c, 'json')));
  return Object.fromEntries(CUSTOMERS.map((c, i) => [c, vals[i]?.emails ?? DEFAULT_TEAMS[c] ?? []]));
}

// Booker e-mails per office country, picked on the opening screen.
// Starting lists; once someone saves a country's list on the page, that version wins.
const DEFAULT_BOOKERS = {
  vn: ['van.dinh', 'trang.pham', 'giang.luu', 'giang.nhu'],
  id: ['benny.mabrur', 'mul.yadi'],
  cn: ['cong.ma', 'meitong.su'],
  hk: ['hang.lee'],
  tw: ['may.yang'],
  kr: ['sanghyun.koh'],
};

async function getBookers(env) {
  const ccs = Object.keys(COUNTRIES);
  const vals = await Promise.all(ccs.map((c) => env.BOOKINGS.get('bookers:' + c, 'json')));
  return Object.fromEntries(ccs.map((c, i) => [c,
    vals[i]?.emails ?? (DEFAULT_BOOKERS[c] || []).map((id) => `${id}@${env.ALLOWED_DOMAIN}`)]));
}

// Office country of an e-mail: an overseas booker list it is on, else Korea (HQ).
async function countryOf(env, email) {
  const bookers = await getBookers(env);
  return Object.keys(COUNTRIES).find((cc) => cc !== 'kr' && bookers[cc].includes(email)) || 'kr';
}

// Booker(s) + HQ PICs: the ones ticked at upload (b.pics), else the customer's current HQ PIC list.
const recipients = (b, teams) => [...new Set([...(b.notify || []), ...(b.pics || teams[b.customer] || [])])];

// Mail language per address: Korea side (every HQ PIC and the Korea list) gets
// Korean; overseas bookers get their own language with English underneath.
const COUNTRY_LANG = { vn: 'vi', id: 'id', cn: 'zh', tw: 'zht', hk: 'zht' };
async function langMap(env, teams) {
  const bookers = await getBookers(env);
  const m = new Map();
  for (const [cc, list] of Object.entries(bookers)) for (const e of list) m.set(e, COUNTRY_LANG[cc] || 'en');
  for (const e of [...Object.values(teams).flat(), ...bookers.kr]) m.set(e, 'ko');
  return m;
}
const langOf = (email, m) => m.get(email) || 'en';

// ---------- checker ----------
async function runCheck(env, { onlyId } = {}) {
  const today = todayKST();
  const bookings = (await listBookings(env)).filter((b) => b.state !== 'departed' && b.state !== 'cancelled' && (!onlyId || b.id === onlyId));
  const labels = await routeLabels(env);
  const teams = await getTeams(env);
  const langs = await langMap(env, teams);
  const lanes = {};
  const log = [];
  for (const b of bookings) {
    try {
      lanes[b.routeId] ??= await getData(env, b.routeId);
      const ev = evaluate(b, lanes[b.routeId], today);
      if (ev.state === 'departed') {
        // Vessel has sailed: stop alerting and remove the booking.
        await env.BOOKINGS.delete('b:' + b.id);
        log.push(`departed ${b.bookingNo}: deleted`);
        continue;
      }
      b.state = ev.state;
      b.currentEta = ev.eta || null;
      b.currentEtd = ev.etd || null;
      b.delayDays = ev.delayDays ?? null;
      b.candidates = ev.candidates.slice(0, 5);
      b.lastCheckedAt = new Date().toISOString();
      if (ev.state === 'alert' && ev.alertKey !== b.lastAlertKey) {
        const to = recipients(b, teams);
        const groups = {};
        for (const e of to) (groups[langOf(e, langs)] ??= []).push(e);
        for (const [lang, group] of Object.entries(groups)) {
          const { subject, html } = alertMail(b, ev, labels[b.routeId] || b.routeId, lang);
          await sendMail(env, group, subject, html);
        }
        b.lastAlertKey = ev.alertKey;
        b.lastAlertAt = new Date().toISOString();
        b.lastAlertTo = to;
        log.push(`mail ${b.bookingNo} -> ${to.join(',')}`);
      }
      await putBooking(env, b);
    } catch (e) {
      log.push(`error ${b.bookingNo}: ${e.message}`);
      console.error(e);
    }
  }
  return { today, checked: bookings.length, log };
}

// ---------- booking Excel uploads ----------
// Staff page → original file in KV ("up:<id>" meta, "upf:<id>" bytes) until the Mon/Wed/Fri Claude task
// reads it and posts the rows it understood. Processed files and records are deleted (user 2026-12-18).
const UPLOAD_MAX = 5 * 1024 * 1024;
async function listUploads(env) {
  const page = await env.BOOKINGS.list({ prefix: 'up:' });
  const vals = await Promise.all(page.keys.map((k) => env.BOOKINGS.get(k.name, 'json')));
  return vals.filter(Boolean).sort((a, b) => b.at.localeCompare(a.at));
}
async function saveUpload(env, by, name, bytes, { customer, pics }) {
  name = String(decodeURIComponent(name || '')).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) || 'upload.xlsx';
  if (!/\.(xlsx|xls|csv)$/i.test(name)) return [400, { error: 'Please upload an Excel file (.xlsx, .xls or .csv).' }];
  if (!bytes.byteLength) return [400, { error: 'The file is empty.' }];
  if (bytes.byteLength > UPLOAD_MAX) return [400, { error: 'The file is larger than 5 MB.' }];
  if ((await listUploads(env)).filter((u) => u.state === 'pending').length >= 20) return [429, { error: 'Too many files are waiting. Please try again after the next run.' }];
  const up = { id: crypto.randomUUID(), name, customer, pics, size: bytes.byteLength, by, at: new Date().toISOString(), state: 'pending' };
  await env.BOOKINGS.put('upf:' + up.id, bytes, { expirationTtl: 30 * 86400 });
  await env.BOOKINGS.put('up:' + up.id, JSON.stringify(up), { expirationTtl: 60 * 86400 });
  return [201, { ok: true, id: up.id }];
}

// Tracker token only:
// GET  /api/uploads/pending          → {items, routes:[{routeId, label}]}
// GET  /api/uploads/<id>/file        → original bytes
// POST /api/uploads/<id>/process     {rows:[{row, bookingNo, bl?, routeId, vessel, voyage?, memo?}], skipped:[{row, bookingNo, reason}]}
async function uploadApi(request, env, url) {
  if (url.pathname === '/api/uploads/pending' && request.method === 'GET') {
    const meta = await getData(env, 'route_meta');
    return json({ items: (await listUploads(env)).filter((u) => u.state === 'pending'), routes: meta.map((m) => ({ routeId: m.routeId, label: m.label })) });
  }
  const m = /^\/api\/uploads\/([0-9a-f-]{36})\/(file|process)$/.exec(url.pathname);
  const up = m && await env.BOOKINGS.get('up:' + m[1], 'json');
  if (!up) return json({ error: 'not found' }, 404);
  if (m[2] === 'file' && request.method === 'GET') {
    const bytes = await env.BOOKINGS.get('upf:' + up.id, 'arrayBuffer');
    return bytes ? new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }) : json({ error: 'file gone' }, 410);
  }
  if (m[2] !== 'process' || request.method !== 'POST') return json({ error: 'not found' }, 404);
  if (up.state !== 'pending') return json({ error: 'already ' + up.state }, 409);
  const body = await request.json().catch(() => ({}));
  const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
  const errors = (Array.isArray(body.skipped) ? body.skipped : []).slice(0, 300).map((x) => ({ row: Number(x.row) || 0, bookingNo: clip(x.bookingNo, 40), reason: clip(x.reason, 120) }));
  const labels = await routeLabels(env);
  const country = await countryOf(env, up.by);
  const existing = (await listBookings(env)).filter((b) => b.state !== 'cancelled' && b.state !== 'departed');
  const today = todayKST();
  const lanes = {};
  let added = 0, merged = 0;
  for (const row of (Array.isArray(body.rows) ? body.rows : []).slice(0, 300)) {
    const err = (reason) => errors.push({ row: Number(row.row) || 0, bookingNo: clip(row.bookingNo, 40), reason });
    const bookingNo = clip(row.bookingNo, 40), bl = clip(row.bl, 60), memo = clip(row.memo, 80);
    if (!bookingNo) { err('No booking number'); continue; }
    if (!ROUTE_RE.test(row.routeId || '') || !labels[row.routeId]) { err('Route not found on the schedule pages'); continue; }
    const dup = existing.find((b) => b.bookingNo === bookingNo && b.customer === up.customer);
    if (dup) {   // same booking again: keep it, refresh the reference fields
      if (bl) dup.bl = bl; if (memo) dup.memo = memo;
      dup.pics = [...new Set([...(dup.pics || []), ...(up.pics || [])])];
      await putBooking(env, dup); merged++; continue;
    }
    try { lanes[row.routeId] ??= await getData(env, row.routeId); } catch { err('Schedule data unavailable'); continue; }
    // Booked sailing taken from the live schedule, so origEta is what the schedule says now.
    const ev = evaluate({ vessel: clip(row.vessel, 60), voyage: clip(row.voyage, 30) }, lanes[row.routeId], today);
    if (ev.state === 'missing') { err(`Vessel ${clip(row.vessel, 60)} ${clip(row.voyage, 30)} is not on the ${labels[row.routeId]} schedule`); continue; }
    if (ev.state === 'departed') { err('Vessel has already departed'); continue; }
    const b = {
      id: crypto.randomUUID(), customer: up.customer, country, bookingNo, bl, memo, routeId: row.routeId, carrier: ev.carrier,
      vessel: clip(row.vessel, 60), voyage: clip(row.voyage, 30), origEtd: ev.etd, origEta: ev.eta,
      notify: [up.by], pics: up.pics || [], booker: up.by, createdBy: up.by, source: 'excel:' + up.name,
      createdAt: new Date().toISOString(), state: 'ok', currentEta: ev.eta, currentEtd: ev.etd, delayDays: 0, candidates: [],
    };
    await putBooking(env, b); existing.push(b); added++;
  }
  // Mark done before deleting so a retry can't register twice.
  up.state = 'done';
  await env.BOOKINGS.put('up:' + up.id, JSON.stringify(up), { expirationTtl: 86400 });
  await env.BOOKINGS.delete('upf:' + up.id);
  try { await uploadResultMail(env, up, { added, merged, errors }); } catch (e) { console.error('upload mail', e); }
  await env.BOOKINGS.delete('up:' + up.id);
  return json({ ok: true, added, merged, errors });
}

async function uploadResultMail(env, up, r) {
  const td = 'padding:7px 10px;border-top:1px solid #e6e1d8;font-size:13px;color:#1c1a17';
  const rows = r.errors.slice(0, 100).map((e) => `<tr><td style="${td}">${e.row || ''}</td><td style="${td}">${esc(e.bookingNo)}</td><td style="${td}">${esc(e.reason)}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:20px 12px;background:#f4f1ec;font-family:'Malgun Gothic','Apple SD Gothic Neo','Segoe UI',Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border-top:5px solid #a50034">
<tr><td style="padding:20px 22px">
<div style="font-size:12px;color:#8a847a;letter-spacing:1px">BOOKING VESSEL ALERTS · EXCEL UPLOAD</div>
<div style="font-size:20px;font-weight:bold;color:#1c1a17;margin-top:6px">${esc(up.name)} (${esc(up.customer)})</div>
<div style="font-size:14px;color:#3a362f;margin-top:10px"><b>${r.added}</b> bookings registered · <b>${r.merged}</b> already registered (updated) · <b style="color:#c0392b">${r.errors.length}</b> not registered</div>
<div style="font-size:13px;color:#3a362f;margin-top:6px">Alerts go to you${(up.pics || []).length ? ' and ' + esc(up.pics.join(', ')) : ''} when a sailing on the same route arrives earlier than the booked vessel (checked every day 9:00 KST).</div>
${rows ? `<div style="font-size:14px;font-weight:bold;margin:18px 0 6px">Not registered</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e6e1d8"><tr><td style="padding:7px 10px;font-size:11px;color:#8a847a">ROW</td><td style="padding:7px 10px;font-size:11px;color:#8a847a">BOOKING</td><td style="padding:7px 10px;font-size:11px;color:#8a847a">REASON</td></tr>${rows}</table>` : ''}
</td></tr></table></body></html>`;
  await sendMail(env, [up.by], `[LX Pantos] Booking upload processed — ${r.added} registered, ${r.errors.length} not registered (${up.name})`, html);
}

// ---------- HTTP ----------
async function handle(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === '/' && request.method === 'GET') {
    return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  // MBL arrival tracking (homepage footer form, mail stop link, Claude tracker).
  const mblRes = await handleMbl(request, env, url);
  if (mblRes) return mblRes;
  // Vessel tracking (homepage 모선 추적 panel, Claude tracker).
  const vslRes = await handleVessel(request, env, url);
  if (vslRes) return vslRes;
  const authRes = await handleAuth(request, env, url);
  if (authRes) return authRes;
  if (url.pathname === '/api/login' && request.method === 'POST') return login(request, env);
  if (url.pathname === '/api/logout' && request.method === 'POST') return logout();
  if (url.pathname.startsWith('/api/uploads/')) {
    if (!tokenOk(request, env)) return json({ error: 'forbidden' }, 403);
    return uploadApi(request, env, url);
  }
  // Market rate (40ft): public read for the homepage, admins enter / upload on the staff page.
  if (url.pathname.startsWith('/api/mkt')) {
    const who = url.pathname === '/api/mkt/public' ? null : await signedIn(request, env);
    const admin = who ? isAdmin(env, (await accountSession(request, env))?.empno || '') : false;
    return (await handleMarket(request, env, url, { user: who, admin })) || json({ error: 'not found' }, 404);
  }
  // Who is acting: the e-mail the session cookie was signed for.
  const user = await signedIn(request, env);
  if (!user) return json({ error: 'login' }, 401);

  if (url.pathname === '/api/me') return json({ admin: isAdmin(env, (await accountSession(request, env))?.empno || ''), email: user, country: await countryOf(env, user), domain: env.ALLOWED_DOMAIN, customers: CUSTOMERS, countries: COUNTRIES });

  // Booking list upload (Excel), registered Mon/Wed/Fri by the Claude task (see uploadApi).
  if (url.pathname === '/api/uploads' && request.method === 'POST') {
    const customer = decodeURIComponent(request.headers.get('x-customer') || '');
    if (!CUSTOMERS.includes(customer)) return json({ error: 'Please select a customer.' }, 400);
    // Ticked HQ PICs get the alerts for every booking in this file.
    const { emails: pics, bad } = cleanEmails(request.headers.get('x-cc'), null, env);
    if (bad.length) return json({ error: `Only @${env.ALLOWED_DOMAIN} addresses can receive alerts: ${bad.join(', ')}` }, 400);
    const [status, data] = await saveUpload(env, user, request.headers.get('x-filename'), await request.arrayBuffer(), { customer, pics: pics.slice(0, 10) });
    return json(data, status);
  }
  if (url.pathname === '/api/uploads' && request.method === 'GET') {
    return json((await listUploads(env)).filter((u) => u.state === 'pending').map((u) => ({ name: u.name, customer: u.customer, by: u.by, at: u.at })));
  }

  if (url.pathname === '/api/teams' && request.method === 'GET') return json(await getTeams(env));
  if (url.pathname === '/api/bookers' && request.method === 'GET') return json(await getBookers(env));

  const bk = /^\/api\/bookers\/([a-z]{2})$/.exec(url.pathname);
  if (bk && request.method === 'PUT') {
    if (!COUNTRIES[bk[1]]) return json({ error: 'Unknown country.' }, 400);
    const body = await request.json().catch(() => ({}));
    const { emails, bad } = cleanEmails(body.emails, null, env);
    if (bad.length) return json({ error: `Only @${env.ALLOWED_DOMAIN} addresses are allowed: ${bad.join(', ')}` }, 400);
    await env.BOOKINGS.put('bookers:' + bk[1], JSON.stringify({ emails, updatedBy: user || 'staff', updatedAt: new Date().toISOString() }));
    return json({ country: bk[1], emails });
  }

  // Customer names may hold '&' (F&F), sent URL-encoded.
  const team = /^\/api\/teams\/([A-Z0-9%&-]+)$/.exec(url.pathname);
  if (team) team[1] = decodeURIComponent(team[1]);
  if (team && request.method === 'PUT') {
    if (!CUSTOMERS.includes(team[1])) return json({ error: 'Unknown customer.' }, 400);
    const body = await request.json().catch(() => ({}));
    const { emails, bad } = cleanEmails(body.emails, null, env);
    if (bad.length) return json({ error: `Only @${env.ALLOWED_DOMAIN} addresses can receive alerts: ${bad.join(', ')}` }, 400);
    await env.BOOKINGS.put('team:' + team[1], JSON.stringify({ emails, updatedBy: user || 'staff', updatedAt: new Date().toISOString() }));
    return json({ customer: team[1], emails });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (e) {
      console.error(e);
      return json({ error: e.message }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    const r = await runCheck(env);
    console.log(JSON.stringify(r));
  },
};
