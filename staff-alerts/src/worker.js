// Staff-only page: customer + HQ PIC + MBL Excel upload (2026-12-18: booking vessel alerts removed).
// - /api/* needs a signed-in, admin-approved account: employee no. + password (see auth.js).
// - Also serves MBL / vessel arrival tracking (mbl.js, vessel.js) for the homepage forms.

import page from './page.html';
import { handleMbl, saveUpload, listUploads } from './mbl.js';
import { handleVessel } from './vessel.js';
import { handleAuth, loginWithEmpno, accountSession, isAdmin } from './auth.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
// Office countries (overseas staff sign in by name if they are on that country's list).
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

// ---------- e-mail lists ----------
function cleanEmails(input, user, env) {
  const list = (Array.isArray(input) ? input : String(input || '').split(/[,;\s]+/))
    .map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  const all = [...new Set(user ? [user, ...list] : list)];
  const bad = all.filter((e) => !/^[^@\s]+@[^@\s]+$/.test(e) || !inDomain(e, env));
  return { emails: all, bad };
}

// HQ ops staff per customer, edited on the page; checked ones are Cc'd on an Excel upload's mails.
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
  // Who is acting: the e-mail the session cookie was signed for.
  const user = await signedIn(request, env);
  if (!user) return json({ error: 'login' }, 401);

  if (url.pathname === '/api/me') return json({ admin: isAdmin(env, (await accountSession(request, env))?.empno || ''), email: user, country: await countryOf(env, user), domain: env.ALLOWED_DOMAIN, customers: CUSTOMERS, countries: COUNTRIES });

  // MBL Excel bulk upload (processed Mon/Wed/Fri by the Claude task; see mbl.js).
  if (url.pathname === '/api/mbl/uploads' && request.method === 'POST') {
    const customer = decodeURIComponent(request.headers.get('x-customer') || '');
    if (!CUSTOMERS.includes(customer)) return json({ error: 'Please select a customer.' }, 400);
    // Checked HQ PICs → Cc on every mail of this upload.
    const { emails: cc, bad } = cleanEmails(request.headers.get('x-cc'), null, env);
    if (bad.length) return json({ error: `Only @${env.ALLOWED_DOMAIN} addresses can be copied: ${bad.join(', ')}` }, 400);
    const [status, data] = await saveUpload(env, user, request.headers.get('x-filename'), await request.arrayBuffer(), { customer, cc: cc.slice(0, 5) });
    return json(data, status);
  }
  if (url.pathname === '/api/mbl/uploads' && request.method === 'GET') {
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
};
