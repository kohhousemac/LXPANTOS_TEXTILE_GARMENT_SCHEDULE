// Shared mail helpers: HTML escaping and sending from Gmail (see sendMail below).

import { connect } from 'cloudflare:sockets';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

function buildMessage(from, fromName, to, subject, html, cc = [], inline = []) {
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
    'MIME-Version: 1.0',
    ...(parts ? [`Content-Type: ${parts.type}`, '', parts.body] : ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body]),
  ].join('\r\n');
}

async function smtpSend(env, to, subject, html, cc = [], inline = []) {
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
    await send(buildMessage(env.SMTP_USER, env.MAIL_FROM_NAME || 'LX Pantos Vessel Alerts', to, subject, html, cc, inline) + '\r\n.');
    await reply(250);
    await send('QUIT');
  } finally {
    socket.close().catch(() => {});
  }
}

export async function sendMail(env, to, subject, html, cc = [], inline = []) {
  if (env.MAIL_MODE !== 'gmail') {
    console.log(`[MAIL:log] to=${to.join(',')}${cc.length ? ' cc=' + cc.join(',') : ''} subject=${subject}`);
    return { logged: true };
  }
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('Gmail is not set up (SMTP_USER / SMTP_PASS).');
  await smtpSend(env, to, subject, html, cc, inline);
  return { sent: true };
}
