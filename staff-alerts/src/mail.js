// Booking vessel alert mail + sending from Gmail (see sendMail below).

import { connect } from 'cloudflare:sockets';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const md = (iso) => (iso ? iso.slice(5).replace('-', '/') : '-');

const LOGO = 'https://lxpantosfashion.co.kr/mail-logo.png';
const RED = '#a50034';

const TEXT = {
  en: {
    subject: 'Vessel change', earlier: (d) => `${d}d earlier`, closed: 'closed', switch: 'Switch', open: 'Open booking',
    lead: (delayed) => `${delayed ? 'The vessel on your booking has been delayed, and ' : ''}<b>${delayed ? 'another' : 'Another'} sailing on the same route arrives earlier</b> than your booked vessel. Please review switching to a different vessel.`,
    customer: 'Customer', bookingNo: 'SO No.', bl: 'MBL No.', route: 'Route', booked: 'Booked vessel', eta: 'ETA',
    slipped: (o, n, d) => `At booking ${o} → now <b style="color:#c0392b">${n} (+${d} days)</b>`,
    table: 'Sailings arriving earlier', cols: ['Carrier', 'Vessel / Voyage', 'ETD', 'ETA', 'Gain'],
    foot: 'Carrier contracts, rates and space are not checked. Please confirm with the carrier before switching.',
  },
  ko: {
    subject: '모선 변경', earlier: (d) => `${d}일 빠름`, closed: '부킹 불가', switch: '이 배로 변경', open: '부킹 열기',
    lead: (delayed) => `${delayed ? '부킹하신 모선의 도착이 늦어졌고, ' : ''}<b>같은 구간에 더 빨리 도착하는 스케쥴</b>이 있습니다. 타 모선으로 변경을 검토해 주세요.`,
    customer: '고객사', bookingNo: 'SO 번호', bl: 'MBL 번호', route: '구간', booked: '부킹 모선', eta: '도착 예정(ETA)',
    slipped: (o, n, d) => `부킹 시 ${o} → 현재 <b style="color:#c0392b">${n} (${d}일 지연)</b>`,
    table: '더 빨리 도착하는 스케쥴', cols: ['선사', '모선 / 항차', 'ETD', 'ETA', '차이'],
    foot: '선사 계약·운임·잔여 선복은 확인되지 않은 정보이니 변경 전 선사에 확인해 주세요.',
  },
};

// Overseas bookers: their own language first, English underneath. Field
// labels and table columns stay in English (shipping terms).
const LOCAL = {
  vi: {
    subject: 'Đổi tàu', switch: 'Đổi tàu', open: 'Mở booking', table: 'Các chuyến đến sớm hơn',
    lead: (delayed) => `${delayed ? 'Tàu trong booking của bạn đã bị trễ, và ' : ''}<b>${delayed ? 'có' : 'Có'} chuyến khác cùng tuyến đến sớm hơn</b> tàu đã book. Vui lòng xem xét đổi sang tàu khác.`,
    foot: 'Hợp đồng, giá cước và chỗ trống của hãng tàu chưa được kiểm tra. Vui lòng xác nhận với hãng tàu trước khi đổi.',
  },
  id: {
    subject: 'Ganti kapal', switch: 'Ganti kapal', open: 'Buka booking', table: 'Pelayaran yang tiba lebih awal',
    lead: (delayed) => `${delayed ? 'Kapal pada booking Anda mengalami keterlambatan, dan ' : ''}<b>${delayed ? 'ada' : 'Ada'} pelayaran lain di rute yang sama yang tiba lebih awal</b> dari kapal yang Anda booking. Mohon pertimbangkan untuk ganti kapal.`,
    foot: 'Kontrak, tarif, dan ruang muat dari pelayaran belum dicek. Mohon konfirmasi ke pihak pelayaran sebelum mengganti.',
  },
  zh: {
    subject: '换船', switch: '换到此船', open: '打开订舱', table: '更早到达的船期',
    lead: (delayed) => `${delayed ? '您订舱的船舶已延误，' : ''}<b>同航线有其他船期比您订舱的船更早到达</b>，请考虑更换船舶。`,
    foot: '船公司合同、运价及舱位未经核实，更换前请与船公司确认。',
  },
  zht: {
    subject: '換船', switch: '換到此船', open: '開啟訂艙', table: '更早抵達的船期',
    lead: (delayed) => `${delayed ? '您訂艙的船舶已延誤，' : ''}<b>同航線有其他船期比您訂艙的船更早抵達</b>，請考慮更換船舶。`,
    foot: '船公司合約、運價及艙位未經核實，更換前請與船公司確認。',
  },
};

function textFor(lang) {
  if (TEXT[lang]) return TEXT[lang];
  const l = LOCAL[lang];
  const en = TEXT.en;
  if (!l) return en;
  const grey = (s) => `<span style="color:#726d64">${s}</span>`;
  return {
    ...en,
    subject: `${l.subject} / ${en.subject}`,
    switch: `${l.switch} / ${en.switch}`,
    open: `${l.open} / ${en.open}`,
    table: `${l.table} / ${en.table}`,
    lead: (d) => `${l.lead(d)}<br>${grey(en.lead(d))}`,
    foot: `${l.foot}<br>${en.foot}`,
  };
}

export function alertMail(booking, ev, routeLabel, lang = 'en') {
  const t = textFor(lang);
  const delayed = ev.delayDays > 0;
  const subject = `[${t.subject}] ${booking.customer ? booking.customer + ' · ' : ''}${booking.bl || booking.bookingNo}`;
  const so = booking.soNo || (booking.bl && booking.bookingNo !== booking.bl ? booking.bookingNo : '');
  const best = Math.max(0, ...ev.candidates.map((c) => c.daysEarlier || 0));
  const font = "font-family:'Segoe UI','Malgun Gothic','Apple SD Gothic Neo',Pretendard,Arial,sans-serif";
  const muted = 'color:#8a847a';
  const cap = `${muted};font-size:11px;letter-spacing:.06em;text-transform:uppercase`;
  const pill = (txt, bg, fg) => `<span style="display:inline-block;background:${bg};color:${fg};font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;white-space:nowrap">${txt}</span>`;

  // One card per earlier sailing (cards read better than a wide table on phones).
  const cards = ev.candidates.map((c) => `
      <tr><td style="padding:0 0 10px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border:1px solid #e8e3da;border-radius:10px;background:#ffffff">
          <tr>
            <td style="padding:14px 16px;vertical-align:top">
              <div style="${cap}">${esc(c.carrier)}</div>
              <div style="font-size:16px;font-weight:700;color:#1c1a17;margin-top:3px">${esc(c.vessel)} <span style="font-weight:400;${muted}">${esc(c.voyage)}</span></div>
              <div style="font-size:13px;color:#4a463f;margin-top:6px">ETD <b>${md(c.etd)}</b> &nbsp;→&nbsp; ETA <b style="color:#1f7a3a">${md(c.eta)}</b></div>
              ${c.closedCarriers ? `<div style="font-size:11px;${muted};margin-top:4px">${esc(c.closedCarriers)} ${t.closed}</div>` : ''}
            </td>
            <td style="padding:14px 16px;vertical-align:middle;text-align:right;width:1%">
              ${pill(t.earlier(c.daysEarlier), '#e6f4ea', '#1f7a3a')}
            </td>
          </tr>
        </table>
      </td></tr>`).join('');

  const info = (k, v) => `<tr><td style="padding:7px 0;${muted};font-size:13px;width:38%;vertical-align:top">${k}</td><td style="padding:7px 0;font-size:13px;color:#1c1a17">${v}</td></tr>`;

  const html = `<div style="background:#f4f1ec;padding:24px 12px;${font}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;border-collapse:collapse">
  <tr><td style="background:#ffffff;border-radius:14px 14px 0 0;border-top:5px solid ${RED};padding:20px 24px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td><img src="${LOGO}" alt="LX Pantos" width="120" height="25" style="display:block;border:0"></td>
      <td style="text-align:right;${cap}">Vessel Alert</td>
    </tr></table>
  </td></tr>

  <tr><td style="background:#ffffff;padding:4px 24px 20px">
    <div style="font-size:22px;font-weight:800;color:#1c1a17;line-height:1.3">${esc(booking.customer || booking.bookingNo)}</div>
    <div style="margin-top:8px">${best ? pill('▲ ' + t.earlier(best), '#e6f4ea', '#1f7a3a') : ''}${delayed ? ' ' + pill(lang === 'ko' ? ev.delayDays + '일 지연' : '+' + ev.delayDays + 'd delay', '#fdecee', '#b3261e') : ''}</div>
    <p style="font-size:14px;line-height:1.6;color:#3a362f;margin:14px 0 0">${t.lead(delayed)}</p>
  </td></tr>

  <tr><td style="background:#ffffff;padding:0 24px 22px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8f4;border-radius:10px;border-left:4px solid ${RED}">
      <tr><td style="padding:12px 16px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${info(t.bl, `<b>${esc(booking.bl || booking.bookingNo)}</b>${booking.memo ? ` <span style="${muted}">· ${esc(booking.memo)}</span>` : ''}`)}
          ${so ? info(t.bookingNo, esc(so)) : ''}
          ${info(t.route, esc(routeLabel))}
          ${info(t.booked, `${esc(booking.carrier)} · <b>${esc(booking.vessel)}</b> ${esc(booking.voyage)}`)}
          ${info(t.eta, delayed ? t.slipped(md(booking.origEta), md(ev.eta), ev.delayDays) : `<b>${md(ev.eta)}</b>`)}
        </table>
      </td></tr>
    </table>
  </td></tr>

  <tr><td style="background:#ffffff;padding:0 24px 8px">
    <div style="font-size:15px;font-weight:700;color:#1c1a17;margin:0 0 12px">${t.table}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${cards}</table>
  </td></tr>

  <tr><td style="background:#ffffff;padding:0 24px 18px;border-radius:0 0 14px 14px">&nbsp;</td></tr>

  <tr><td style="padding:16px 24px 0;font-size:11px;line-height:1.6;${muted};text-align:center">${t.foot}<br><br>LX Pantos Textile / Garment Schedule · Booking Vessel Alerts</td></tr>
</table>
</div>`;
  return { subject, html };
}

// ---------- sending: Gmail over SMTP (app password) ----------
// SMTP_USER / SMTP_PASS are a Gmail address and its 16-letter app password.
// MAIL_MODE=log only prints, for local testing.

const b64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
// RFC 2047: an encoded word is at most 75 chars, so long (Korean) subjects are split into
// several words on character boundaries and folded; one giant word showed up garbled in some clients.
function encWord(str) {
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  const words = [];
  let cur = '';
  for (const ch of str) {
    if (new TextEncoder().encode(cur + ch).length > 45) { words.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${b64(w)}?=`).join('\r\n ');
}
// Every non-ASCII character as an HTML entity: renders the same even if a client or gateway ignores the charset.
const asciiHtml = (html) => html.replace(/[^\x00-\x7f]/gu, (c) => `&#${c.codePointAt(0)};`);

// Reply headers so a mail lands in an existing Outlook / Gmail conversation (2026-12-20: MBL tracking
// registered from an uploaded .eml/.msg). thread = {messageId, references[], threadIndex, topic}.
// Thread-Index: Outlook's conversation index — parent's 22+ bytes plus one 5-byte child block (MS-OXOMSG 2.2.1.3).
// New conversation index (22 bytes: 0x01, 5 FILETIME bytes, 16-byte GUID) for a conversation we start ourselves.
export function rootThreadIndex() {
  const ft = (BigInt(Date.now()) + 11644473600000n) * 10000n;
  const out = new Uint8Array(22);
  out[0] = 1;
  for (let i = 0; i < 5; i++) out[1 + i] = Number((ft >> BigInt(56 - 8 * i)) & 255n);
  out.set(crypto.getRandomValues(new Uint8Array(16)), 6);
  return btoa(String.fromCharCode(...out));
}
export function childThreadIndex(parentB64) {
  try {
    const p = Uint8Array.from(atob(parentB64), (c) => c.charCodeAt(0));
    if (p.length < 22 || (p.length - 22) % 5) return '';
    let parentFt = 0n;
    for (let i = 0; i < 6; i++) parentFt = (parentFt << 8n) | BigInt(p[i]);
    parentFt <<= 16n;
    const nowFt = (BigInt(Date.now()) + 11644473600000n) * 10000n;
    let delta = nowFt > parentFt ? nowFt - parentFt : 0n;
    let block;
    if ((delta >> 49n) === 0n) block = Number((delta >> 18n) & 0x7fffffffn);
    else block = (0x80000000 | Number((delta >> 23n) & 0x7fffffffn)) >>> 0;
    const out = new Uint8Array(p.length + 5);
    out.set(p);
    out[p.length] = (block >>> 24) & 255; out[p.length + 1] = (block >>> 16) & 255;
    out[p.length + 2] = (block >>> 8) & 255; out[p.length + 3] = block & 255;
    out[p.length + 4] = ((crypto.getRandomValues(new Uint8Array(1))[0] & 15) << 4) | 1;
    return btoa(String.fromCharCode(...out));
  } catch { return ''; }
}
export function threadHeaders(thread) {
  if (!thread || !thread.messageId) return [];
  let refs = [...(thread.references || []).filter((r) => r !== thread.messageId), thread.messageId];
  if (refs.length > 10) refs = [refs[0], ...refs.slice(-9)];   // keep the conversation's first mail
  const out = [`In-Reply-To: ${thread.messageId}`, `References: ${refs.join('\r\n ')}`];
  const ti = thread.ownIndex || (thread.threadIndex ? childThreadIndex(thread.threadIndex) : '');
  if (ti) out.push(`Thread-Index: ${ti}`);
  if (thread.topic) out.push(`Thread-Topic: ${encWord(thread.topic)}`);
  return out;
}

function buildMessage(from, fromName, to, subject, html, cc = [], inline = [], thread = null, messageId = '') {
  const wrap = (x) => x.replace(/.{76}/g, '$&\r\n');
  const body = wrap(b64(asciiHtml(html)));
  // Inline images (e.g. the vessel position map) go in a multipart/related body, referenced as cid:...
  const parts = inline.length ? (() => {
    const bnd = 'lx-' + crypto.randomUUID();
    const out = [`--${bnd}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body];
    inline.forEach((a) => out.push(`--${bnd}`, `Content-Type: ${a.mime}; name="${a.cid}.${a.mime === 'image/jpeg' ? 'jpg' : 'png'}"`, 'Content-Transfer-Encoding: base64',
      `Content-ID: <${a.cid}>`, `Content-Disposition: inline; filename="${a.cid}.${a.mime === 'image/jpeg' ? 'jpg' : 'png'}"`, '', wrap(a.data)));
    out.push(`--${bnd}--`);
    return { type: `multipart/related; boundary="${bnd}"`, body: out.join('\r\n') };
  })() : null;
  return [
    `From: ${encWord(fromName)} <${from}>`,
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: ${encWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId || `<${crypto.randomUUID()}@lxpantosfashionstaff>`}`,
    ...threadHeaders(thread),
    ...(thread && thread.ownIndex && !thread.messageId ? [`Thread-Index: ${thread.ownIndex}`] : []),
    ...(thread && thread.topic && !thread.messageId ? [`Thread-Topic: ${encWord(thread.topic)}`] : []),
    'MIME-Version: 1.0',
    ...(parts ? [`Content-Type: ${parts.type}`, '', parts.body] : ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body]),
  ].join('\r\n');
}

async function smtpSend(env, to, subject, html, cc = [], inline = [], thread = null, messageId = '') {
  const host = env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(env.SMTP_PORT || 465);
  const socket = connect({ hostname: host, port }, { secureTransport: env.SMTP_TLS === 'off' ? 'off' : 'on' });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const dec = new TextDecoder();
  let buf = '';

  // Read one full SMTP reply (last line is "NNN text") and check its code.
  async function reply(expect) {
    for (;;) {
      const lines = buf.split('\r\n');
      const done = lines.slice(0, -1).find((l) => /^\d{3} /.test(l));
      if (done) {
        const end = buf.indexOf(done) + done.length + 2;
        const text = buf.slice(0, end); buf = buf.slice(end);
        if (!String(expect).split('|').includes(done.slice(0, 3))) throw new Error('SMTP: ' + text.trim().slice(0, 200));
        return text;
      }
      const { value, done: eof } = await reader.read();
      if (eof) throw new Error('SMTP: connection closed');
      buf += dec.decode(value, { stream: true });
    }
  }
  const send = (line) => writer.write(new TextEncoder().encode(line + '\r\n'));

  try {
    await reply(220);
    await send('EHLO lxpantosfashionstaff'); await reply(250);
    if (env.SMTP_PASS) {
      await send('AUTH LOGIN'); await reply(334);
      await send(btoa(env.SMTP_USER)); await reply(334);
      await send(btoa(env.SMTP_PASS)); await reply(235);
    }
    await send(`MAIL FROM:<${env.SMTP_USER}>`); await reply(250);
    for (const r of [...to, ...cc]) { await send(`RCPT TO:<${r}>`); await reply('250|251'); }
    await send('DATA'); await reply(354);
    await send(buildMessage(env.SMTP_USER, env.MAIL_FROM_NAME || 'LX Pantos Vessel Alerts', to, subject, html, cc, inline, thread, messageId) + '\r\n.');
    await reply(250);
    await send('QUIT');
  } finally {
    socket.close().catch(() => {});
  }
}

// Returns {sent|logged, messageId} — the Message-ID lets the next mail reply to this one (MBL daily chain).
export async function sendMail(env, to, subject, html, cc = [], inline = [], thread = null) {
  const messageId = `<${crypto.randomUUID()}@lxpantosfashionstaff>`;
  if (env.MAIL_MODE !== 'gmail') {
    console.log(`[MAIL:log] to=${to.join(',')}${cc.length ? ' cc=' + cc.join(',') : ''} subject=${subject}${thread && thread.messageId ? ' in-reply-to=' + thread.messageId : ''}`);
    if (env.MAIL_LOG_HTML) console.log(html);
    return { logged: true, messageId };
  }
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('Gmail is not set up (SMTP_USER / SMTP_PASS).');
  await smtpSend(env, to, subject, html, cc, inline, thread, messageId);
  return { sent: true, messageId };
}

// ---------- Excel upload result mail (redesigned 2026-12-21) ----------
// r = {added, merged, errors:[{row, bookingNo, reason}], quiet:{centralAmerica, lcl, departed, noFaster}, registered:[{bl, vessel, voyage, route, etd, eta, carrier}]}
const UP_TEXT = {
  ko: {
    cap: '부킹 리스트 등록', asOf: (d) => `${d} 스케줄 기준`, added: '등록', merged: '업데이트', errors: '등록 안 됨', quiet: '제외',
    lead: (pics) => `매일 오전 9시(KST)에 홈페이지 스케줄과 비교해, 같은 구간에 더 빨리 도착하는 배가 생기면 ${pics ? '<b>나와 아래 담당자</b>에게' : '<b>나에게</b>'} 메일을 보냅니다. 배가 출항하면 자동으로 빠집니다.`,
    regTitle: '등록된 부킹', errTitle: '등록 안 된 줄', errHint: '엑셀을 고쳐 다시 올리면 이 줄만 새로 등록됩니다.', quietTitle: '확인 대상이 아니라 뺀 줄',
    q: { centralAmerica: '중남미(과테말라·니카라과)', lcl: 'LCL', departed: '이미 출항', noFaster: '더 빠른 배 없는 구간' },
    picTitle: '알림 받는 사람', row: (n) => `${n}행`, more: (n) => `외 ${n}건`,
    reasons: [[/No MBL/i, 'MBL(B/L) 번호가 없음'], [/Route not found/i, '홈페이지 스케줄에 없는 구간'], [/not on the (.+) schedule/i, (m) => `${m[1]} 스케줄에 없는 모선·항차`], [/Schedule data unavailable/i, '스케줄 데이터를 읽지 못함(다음 업로드 때 다시)']],
    subject: (r, name) => `[LX Pantos] 부킹 리스트 등록 결과 ${md(r.today)} — 등록 ${r.added}건${r.errors.length ? ` · 등록 안 됨 ${r.errors.length}건` : ''} (${name})`,
    foot: '파일은 처리 후 서버에서 삭제됩니다.',
  },
  en: {
    cap: 'Booking list upload', asOf: (d) => `schedule as of ${d}`, added: 'Registered', merged: 'Updated', errors: 'Not registered', quiet: 'Left out',
    lead: (pics) => `Every day at 9:00 KST each booking is compared with the homepage schedules. If another sailing on the same route arrives earlier, ${pics ? '<b>you and the PICs below</b> get' : '<b>you</b> get'} a mail. Bookings drop off once the vessel sails.`,
    regTitle: 'Registered bookings', errTitle: 'Rows not registered', errHint: 'Fix these rows and upload again; only they will be added.', quietTitle: 'Left out (not checked)',
    q: { centralAmerica: 'Central America (Guatemala, Nicaragua)', lcl: 'LCL', departed: 'Already sailed', noFaster: 'No faster sailing on route' },
    picTitle: 'Alerts go to', row: (n) => `Row ${n}`, more: (n) => `+${n} more`,
    reasons: [[/No MBL/i, 'No MBL (B/L) number'], [/Route not found/i, 'Route is not on the schedule pages'], [/not on the (.+) schedule/i, (m) => `Vessel/voyage not on the ${m[1]} schedule`]],
    subject: (r, name) => `[LX Pantos] Booking list upload ${md(r.today)} — ${r.added} registered${r.errors.length ? `, ${r.errors.length} not registered` : ''} (${name})`,
    foot: 'The file is deleted from the server after processing.',
  },
};

export function uploadResultMail(up, r, lang = 'en') {
  const t = UP_TEXT[lang] || UP_TEXT.en;
  const font = "font-family:'Malgun Gothic','Apple SD Gothic Neo','Segoe UI',Pretendard,Arial,sans-serif";
  const muted = 'color:#8a847a';
  const cap = `${muted};font-size:11px;letter-spacing:.06em;text-transform:uppercase`;
  const pill = (txt, bg, fg) => `<span style="display:inline-block;background:${bg};color:${fg};font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;white-space:nowrap;margin:0 4px 6px 0">${txt}</span>`;
  const reason = (s) => {
    for (const [re, out] of t.reasons) { const m = re.exec(s || ''); if (m) return typeof out === 'function' ? out(m) : out; }
    return s || '';
  };
  const q = r.quiet || {};
  const quietN = ['centralAmerica', 'lcl', 'departed', 'noFaster'].reduce((n, k) => n + (q[k] || 0), 0);
  const pics = up.pics || [];

  const tile = (n, label, fg, bg) => `<td width="25%" style="padding:0 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};border-radius:10px"><tr><td style="padding:12px 6px;text-align:center">
    <div style="font-size:24px;font-weight:800;color:${fg};line-height:1.1">${n}</div><div style="font-size:11px;color:${fg};margin-top:4px;opacity:.85">${label}</div></td></tr></table></td>`;

  const section = (title, body, hint = '') => `<tr><td style="background:#ffffff;padding:6px 24px 16px">
    <div style="font-size:15px;font-weight:700;color:#1c1a17;margin:0 0 ${hint ? 2 : 10}px">${title}</div>
    ${hint ? `<div style="font-size:12px;${muted};margin:0 0 10px">${hint}</div>` : ''}${body}</td></tr>`;

  const reg = (r.registered || []).slice(0, 40);
  const regRows = reg.map((b, i) => `<tr><td style="padding:10px 0;${i ? 'border-top:1px solid #efebe4;' : ''}vertical-align:top">
      <div style="font-size:14px;font-weight:700;color:#1c1a17">${esc(b.bl)}</div>
      <div style="font-size:12px;${muted};margin-top:2px">${esc(b.route || '')}</div></td>
    <td style="padding:10px 0;${i ? 'border-top:1px solid #efebe4;' : ''}vertical-align:top;text-align:right">
      <div style="font-size:13px;color:#1c1a17">${esc(b.carrier ? b.carrier + ' · ' : '')}<b>${esc(b.vessel)}</b> ${esc(b.voyage || '')}</div>
      <div style="font-size:12px;color:#4a463f;margin-top:2px">ETD ${md(b.etd)} → ETA <b>${md(b.eta)}</b></div></td></tr>`).join('');
  const more = (r.registered || []).length - reg.length;

  const errs = r.errors.slice(0, 60);
  const errRows = errs.map((e) => `<tr><td style="padding:0 0 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fdf3f2;border-radius:8px;border-left:3px solid #c0392b"><tr>
      <td style="padding:9px 12px;font-size:12px;${muted};white-space:nowrap;width:1%;vertical-align:top">${e.row ? t.row(e.row) : ''}</td>
      <td style="padding:9px 12px 9px 0;vertical-align:top"><div style="font-size:13px;font-weight:700;color:#1c1a17">${esc(e.bookingNo || '-')}</div>
      <div style="font-size:12px;color:#8e2a20;margin-top:2px">${esc(reason(e.reason))}</div></td></tr></table></td></tr>`).join('');

  const quietPills = ['centralAmerica', 'lcl', 'departed', 'noFaster'].filter((k) => q[k] > 0)
    .map((k) => pill(`${t.q[k]} ${q[k]}`, '#f1eee8', '#6b655b')).join('');

  const html = `<div style="background:#f4f1ec;padding:24px 12px;${font}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;border-collapse:collapse">
  <tr><td style="background:#ffffff;border-radius:14px 14px 0 0;border-top:5px solid ${RED};padding:20px 24px 14px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td><img src="${LOGO}" alt="LX Pantos" width="120" height="25" style="display:block;border:0"></td>
      <td style="text-align:right;${cap}">${t.cap}${r.today ? `<br>${t.asOf(md(r.today))}` : ''}</td>
    </tr></table>
  </td></tr>
  <tr><td style="background:#ffffff;padding:4px 24px 16px">
    <div style="${cap}">${esc(up.customer)}</div>
    <div style="font-size:20px;font-weight:800;color:#1c1a17;line-height:1.35;margin-top:4px;word-break:break-all">${esc(up.name)}</div>
    <p style="font-size:13px;line-height:1.65;color:#3a362f;margin:10px 0 0">${t.lead(pics.length > 0)}</p>
  </td></tr>
  <tr><td style="background:#ffffff;padding:0 20px 18px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      ${tile(r.added, t.added, '#1f7a3a', '#e6f4ea')}${tile(r.merged, t.merged, '#1f4e79', '#e7f0f8')}${tile(r.errors.length, t.errors, r.errors.length ? '#b3261e' : '#8a847a', r.errors.length ? '#fdecee' : '#f4f1ec')}${tile(quietN, t.quiet, '#6b655b', '#f1eee8')}
    </tr></table>
  </td></tr>
  ${reg.length ? section(t.regTitle, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${regRows}</table>${more > 0 ? `<div style="font-size:12px;${muted};margin-top:6px">${t.more(more)}</div>` : ''}`) : ''}
  ${errs.length ? section(t.errTitle, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${errRows}</table>${r.errors.length > errs.length ? `<div style="font-size:12px;${muted}">${t.more(r.errors.length - errs.length)}</div>` : ''}`, t.errHint) : ''}
  ${quietN ? section(t.quietTitle, `<div>${quietPills}</div>`) : ''}
  ${section(t.picTitle, `<div>${[up.by, ...pics.filter((p) => p !== up.by)].map((e) => pill(esc(e), '#faf8f4', '#3a362f')).join('')}</div>`)}
  <tr><td style="background:#ffffff;padding:0 24px 10px;border-radius:0 0 14px 14px">&nbsp;</td></tr>
  <tr><td style="padding:16px 24px 0;font-size:11px;line-height:1.6;${muted};text-align:center">${t.foot}<br>LX Pantos Textile / Garment Schedule · Booking Vessel Alerts</td></tr>
</table>
</div>`;
  return { subject: t.subject(r, up.name), html };
}
