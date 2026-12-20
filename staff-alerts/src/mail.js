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
    customer: 'Customer', bookingNo: 'Booking No.', bl: 'B/L No.', route: 'Route', booked: 'Booked vessel', eta: 'ETA',
    slipped: (o, n, d) => `At booking ${o} → now <b style="color:#c0392b">${n} (+${d} days)</b>`,
    table: 'Sailings arriving earlier', cols: ['Carrier', 'Vessel / Voyage', 'ETD', 'ETA', 'Gain'],
    foot: 'Carrier contracts, rates and space are not checked. Please confirm with the carrier before switching.',
  },
  ko: {
    subject: '모선 변경', earlier: (d) => `${d}일 빠름`, closed: '부킹 불가', switch: '이 배로 변경', open: '부킹 열기',
    lead: (delayed) => `${delayed ? '부킹하신 모선의 도착이 늦어졌고, ' : ''}<b>같은 구간에 더 빨리 도착하는 스케쥴</b>이 있습니다. 타 모선으로 변경을 검토해 주세요.`,
    customer: '고객사', bookingNo: '부킹번호', bl: 'B/L 번호', route: '구간', booked: '부킹 모선', eta: '도착 예정(ETA)',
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
  const subject = `[${t.subject}] ${booking.customer ? booking.customer + ' · ' : ''}${booking.bookingNo}`;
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
          ${info(t.bookingNo, `<b>${esc(booking.bookingNo)}</b>${booking.memo ? ` <span style="${muted}">· ${esc(booking.memo)}</span>` : ''}`)}
          ${booking.bl ? info(t.bl, `<b>${esc(booking.bl)}</b>`) : ''}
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
function childThreadIndex(parentB64) {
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
  const refs = [...(thread.references || []).filter((r) => r !== thread.messageId), thread.messageId].slice(-10);
  const out = [`In-Reply-To: ${thread.messageId}`, `References: ${refs.join('\r\n ')}`];
  const ti = thread.threadIndex ? childThreadIndex(thread.threadIndex) : '';
  if (ti) out.push(`Thread-Index: ${ti}`);
  if (thread.topic) out.push(`Thread-Topic: ${encWord(thread.topic)}`);
  return out;
}

function buildMessage(from, fromName, to, subject, html, cc = [], inline = [], thread = null) {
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
    `Message-ID: <${crypto.randomUUID()}@lxpantosfashionstaff>`,
    ...threadHeaders(thread),
    'MIME-Version: 1.0',
    ...(parts ? [`Content-Type: ${parts.type}`, '', parts.body] : ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body]),
  ].join('\r\n');
}

async function smtpSend(env, to, subject, html, cc = [], inline = [], thread = null) {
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
    await send(buildMessage(env.SMTP_USER, env.MAIL_FROM_NAME || 'LX Pantos Vessel Alerts', to, subject, html, cc, inline, thread) + '\r\n.');
    await reply(250);
    await send('QUIT');
  } finally {
    socket.close().catch(() => {});
  }
}

export async function sendMail(env, to, subject, html, cc = [], inline = [], thread = null) {
  if (env.MAIL_MODE !== 'gmail') {
    console.log(`[MAIL:log] to=${to.join(',')}${cc.length ? ' cc=' + cc.join(',') : ''} subject=${subject}${thread && thread.messageId ? ' in-reply-to=' + thread.messageId : ''}`);
    return { logged: true };
  }
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('Gmail is not set up (SMTP_USER / SMTP_PASS).');
  await smtpSend(env, to, subject, html, cc, inline, thread);
  return { sent: true };
}
