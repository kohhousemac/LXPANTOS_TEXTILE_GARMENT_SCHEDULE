// Reads an Outlook mail saved as .eml (Outlook for Mac / new Outlook / web "Download") or .msg
// (Outlook for Windows: drag the mail to the desktop) in the browser, for MBL tracking (2026-12-20).
// Only the reply headers leave the browser: Message-ID, References, subject, conversation index,
// and To/Cc addresses (the form offers allowed-domain ones as Cc). The mail body is never sent.
// lxReadMailFile(File|ArrayBuffer, name) -> Promise<{messageId, references[], subject, topic, threadIndex, from, to[], cc[]}>
(function (root) {
  var EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  function dec(bytes, label) {
    try { return new TextDecoder(label || 'utf-8', { fatal: !label }).decode(bytes); }
    catch (e) { try { return new TextDecoder(label ? 'utf-8' : 'euc-kr').decode(bytes); } catch (e2) { return ''; } }
  }
  function latin1(bytes) { var s = ''; for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return s; }
  function b64bytes(s) { var b = atob(s.replace(/\s+/g, '')); var u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function bytesB64(u) { return btoa(latin1(u)); }
  // RFC 2047 encoded words (=?charset?B|Q?...?=) inside a header that was read byte-for-byte as latin1.
  function words(s) {
    s = s.replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1');
    s = s.replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, function (m, cs, enc, txt) {
      try {
        var bytes;
        if (enc === 'B' || enc === 'b') bytes = b64bytes(txt);
        else { var t = txt.replace(/_/g, ' '); bytes = []; for (var i = 0; i < t.length; i++) { if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.substr(i + 1, 2))) { bytes.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; } else bytes.push(t.charCodeAt(i) & 255); } bytes = new Uint8Array(bytes); }
        return dec(bytes, cs.toLowerCase());
      } catch (e) { return m; }
    });
    // Raw 8-bit (UTF-8 or EUC-KR) header text that was not encoded.
    if (/[\x80-\xff]/.test(s)) { var u = new Uint8Array(s.length); for (var k = 0; k < s.length; k++) u[k] = s.charCodeAt(k) & 255; s = dec(u); }
    return s;
  }
  function headers(text) {
    var head = text.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
    var h = {};
    head.split(/\r?\n/).forEach(function (line) {
      var m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
      if (m) { var k = m[1].toLowerCase(); if (!(k in h)) h[k] = m[2]; }
    });
    return h;
  }
  function ids(s) { return (String(s || '').match(/<[^<>\s]+>/g) || []); }
  function addrs(s) { return (words(String(s || '')).match(EMAIL) || []).map(function (e) { return e.toLowerCase(); }); }
  function fromHeaders(h) {
    return {
      messageId: ids(h['message-id'])[0] || '',
      references: ids(h['references']).concat(ids(h['in-reply-to'])),
      subject: words(h['subject'] || '').trim(),
      topic: words(h['thread-topic'] || '').trim(),
      threadIndex: (h['thread-index'] || '').trim(),
      from: addrs(h['from'])[0] || '', to: addrs(h['to']), cc: addrs(h['cc']),
    };
  }

  // ---- .msg: OLE compound file (MS-CFB) with MAPI property streams (MS-OXMSG) ----
  function readMsg(buf) {
    var u8 = new Uint8Array(buf), dv = new DataView(buf);
    var u32 = function (o) { return dv.getUint32(o, true); };
    var ss = 1 << dv.getUint16(0x1e, true), mss = 1 << dv.getUint16(0x20, true);
    var cutoff = u32(0x38);
    var sec = function (n) { return (n + 1) * ss; };  // header takes sector -1 (512 or 4096 bytes)
    // DIFAT -> FAT
    var fatSecs = [];
    for (var i = 0; i < 109; i++) { var v = u32(0x4c + i * 4); if (v < 0xfffffffa) fatSecs.push(v); }
    var dif = u32(0x44), ndif = u32(0x48), per = ss / 4 - 1;
    while (ndif-- > 0 && dif < 0xfffffffa) {
      for (i = 0; i < per; i++) { v = u32(sec(dif) + i * 4); if (v < 0xfffffffa) fatSecs.push(v); }
      dif = u32(sec(dif) + per * 4);
    }
    var fat = [];
    fatSecs.forEach(function (s) { for (var j = 0; j < ss / 4; j++) fat.push(u32(sec(s) + j * 4)); });
    function chain(start, table, size, unit, at) {
      var out = new Uint8Array(size), got = 0, n = start, guard = 0;
      while (n < 0xfffffffa && got < size && guard++ < 1e6) {
        var len = Math.min(unit, size - got);
        var part = at(n, len); if (part.length < len) break;
        out.set(part, got); got += len; n = table[n];
      }
      return out.subarray(0, got);
    }
    var bigAt = function (n, len) { return u8.subarray(sec(n), sec(n) + len); };
    function chainLen(start, table) { var c = 0, n = start, g = 0; while (n < 0xfffffffa && g++ < 1e6) { c++; n = table[n]; } return c; }
    var dirStart = u32(0x30);
    var dirBytes = chain(dirStart, fat, chainLen(dirStart, fat) * ss, ss, bigAt);
    var dirs = [];
    for (var o = 0; o + 128 <= dirBytes.length; o += 128) {
      var nl = dirBytes[o + 0x40] | (dirBytes[o + 0x41] << 8);
      var name = ''; for (var c = 0; c + 2 < nl && c < 64; c += 2) { var cc2 = dirBytes[o + c] | (dirBytes[o + c + 1] << 8); if (!cc2) break; name += String.fromCharCode(cc2); }
      var d = new DataView(dirBytes.buffer, dirBytes.byteOffset + o, 128);
      dirs.push({ name: name, type: dirBytes[o + 0x42], left: d.getUint32(0x44, true), right: d.getUint32(0x48, true), child: d.getUint32(0x4c, true), start: d.getUint32(0x74, true), size: d.getUint32(0x78, true) });
    }
    var rootE = dirs[0];
    var mini = chain(rootE.start, fat, rootE.size, ss, bigAt);
    var mfStart = u32(0x3c);
    var mfBytes = u32(0x40) ? chain(mfStart, fat, chainLen(mfStart, fat) * ss, ss, bigAt) : new Uint8Array(0);
    var mfv = new DataView(mfBytes.buffer, mfBytes.byteOffset, mfBytes.length), minifat = [];
    for (i = 0; i + 4 <= mfBytes.length; i += 4) minifat.push(mfv.getUint32(i, true));
    function stream(e) {
      if (e.size < cutoff) return chain(e.start, minifat, e.size, mss, function (n, len) { return mini.subarray(n * mss, n * mss + len); });
      return chain(e.start, fat, e.size, ss, bigAt);
    }
    function kids(idx) {
      var out = [], stack = [dirs[idx].child], g = 0;
      while (stack.length && g++ < 10000) { var k = stack.pop(); if (k === 0xffffffff || !dirs[k]) continue; out.push(dirs[k]); stack.push(dirs[k].left, dirs[k].right); }
      return out;
    }
    function props(list) {
      var p = {};
      list.forEach(function (e) {
        var m = /^__substg1\.0_([0-9A-F]{4})([0-9A-F]{4})$/i.exec(e.name);
        if (m && e.type === 2) p[m[1].toUpperCase() + m[2].toUpperCase()] = e;
      });
      return p;
    }
    function str(p, id) {
      if (p[id + '001F']) return dec(stream(p[id + '001F']), 'utf-16le').replace(/\0+$/, '');
      if (p[id + '001E']) return dec(stream(p[id + '001E'])).replace(/\0+$/, '');
      return '';
    }
    var top = kids(0), P = props(top);
    var hdrText = str(P, '007D');
    var h = hdrText ? fromHeaders(headers(hdrText + '\r\n\r\n')) : { references: [], to: [], cc: [] };
    var conv = P['00710102'] ? bytesB64(stream(P['00710102'])) : '';
    var to = [], cc = [];
    top.filter(function (e) { return e.type === 1 && /^__recip_version1\.0_/i.test(e.name); }).forEach(function (r) {
      var idx = dirs.indexOf(r), list = kids(idx), rp = props(list);
      var addr = (str(rp, '39FE') || str(rp, '3003') || '').toLowerCase();
      if (!/@/.test(addr)) return;
      var typ = 1, pe = list.filter(function (e) { return /^__properties_version1\.0$/i.test(e.name); })[0];
      if (pe) { var pb = stream(pe), pd = new DataView(pb.buffer, pb.byteOffset, pb.length); for (var q = 8; q + 16 <= pb.length; q += 16) if (pd.getUint32(q, true) === 0x0C150003) typ = pd.getUint32(q + 8, true); }
      (typ === 2 ? cc : typ === 1 ? to : []).push(addr);
    });
    return {
      messageId: ids(str(P, '1035'))[0] || h.messageId || '',
      references: ids(str(P, '1039')).concat(ids(str(P, '1042'))).concat(h.references || []),
      subject: str(P, '0037') || h.subject || '',
      topic: str(P, '0070') || h.topic || '',
      threadIndex: conv || h.threadIndex || '',
      from: (str(P, '5D01') || str(P, '0C1F') || h.from || '').toLowerCase(),
      to: to.length ? to : (h.to || []), cc: cc.length ? cc : (h.cc || []),
    };
  }

  function parse(buf, name) {
    var u8 = new Uint8Array(buf);
    var isCfb = u8.length > 512 && u8[0] === 0xd0 && u8[1] === 0xcf && u8[2] === 0x11 && u8[3] === 0xe0;
    var r = isCfb ? readMsg(buf) : fromHeaders(headers(latin1(u8.subarray(0, Math.min(u8.length, 262144)))));
    var seen = {};
    r.references = r.references.filter(function (x) { if (seen[x] || x === r.messageId) return false; seen[x] = 1; return true; }).slice(-10);
    r.kind = isCfb ? 'msg' : 'eml';
    return r;
  }
  root.lxParseMail = parse;
  root.lxReadMailFile = function (file) {
    return (file.arrayBuffer ? file.arrayBuffer() : new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { res(fr.result); }; fr.onerror = rej; fr.readAsArrayBuffer(file); }))
      .then(function (buf) { return parse(buf, file.name); });
  };
})(typeof window !== 'undefined' ? window : globalThis);
