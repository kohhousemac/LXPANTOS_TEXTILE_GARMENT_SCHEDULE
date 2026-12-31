// TIGER SCHEDULE collectors. Paste the whole file into a tab of the carrier's site, then run  sbRun('KMTC') etc.
// It works in the background (one request at a time); poll  sbState()  until done is true, then read  await sbDiff(0), sbDiff(1) ...  (sbOut(i) = all rows)
// Row: vessel|voyage|YYYY-MM-DD etd|YYYY-MM-DD eta|service|closed(1/0). Direct sailings only.
(() => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const kst = new Date(Date.now() + 9 * 36e5), months = [];
  for (let d = new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), 1)), end = kst.getTime() + 60 * 864e5; d.getTime() <= end; d.setUTCMonth(d.getUTCMonth() + 1))
    months.push(d.toISOString().slice(0, 7).replace('-', ''));
  const last = m => m + String(new Date(Date.UTC(+m.slice(0, 4), +m.slice(4), 0)).getUTCDate());
  const iso = s => { const t = String(s).replace(/\D/g, ''); return t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8); };
  const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(b) }); if (!r.ok) throw Error('HTTP ' + r.status); return r.json(); };
  const row = (v, y, a, b, s, c) => [String(v).trim(), String(y).trim(), iso(a), iso(b), s || '', c ? 1 : 0].join('|');
  const J = {
    KMTC: { gap: 1700, lanes: { cntsn_krpus: 'PUS', cntsn_krkan: 'KAN' }, get: async (d, m) => {
      const p = { startCtrCd: 'CN', startPlcCd: 'XGG', startPlcName: '', destCtrCd: 'KR', destPlcCd: d, destPlcName: '', pointChangeYN: '', filterPolCd: '', pointLength: '', searchYN: 'Y', hiddestPlcCd: '', polTrmlStr: '', podTrmlStr: '', filterYn: 'N', filterPodCd: '', filterTs: 'Y', filterDirect: 'Y', filterTranMax: '0', filterTranMin: '0', hidstartPlcCd: '', main: 'N', legIdx: '0', vslType01: '', vslType03: '', unno: '', commodityCd: '', rf: '', calendarOrList: 'L', bound: 'I', eiCatCd: 'I', searchYear: m.slice(0, 4), searchMonth: m.slice(4), startDate: m + '01', endDate: last(m) };
      const r = await fetch('https://api.ekmtc.com/schedule/schedule/leg/search-schedule?' + new URLSearchParams(p)); if (!r.ok) throw Error('HTTP ' + r.status);
      return ((await r.json()).listSchedule || []).filter(x => x.ts == 'N' && /XINGANG/.test(x.polNm) && (!/W$/.test(x.voyNo) || x.rteCd == 'NWX')).map(x => row(x.vslNm, x.voyNo, x.etd, x.eta, x.rteCd, x.bkgClose == 'Y')); } },
    NAMSUNG: { gap: 3000, lanes: { cntsn_krpus: ['BUSAN, KOREA', 'KRPUS'], cntsn_krkan: ['KWANGYANG, KOREA', 'KRKAN'] }, get: async (d, m) =>
      ((await post('/sch/selectScheList', { dma_search: { bukrs: '1000', inpmon: m, inppolds: 'XINGANG, CHINA', inppodds: d[0], inppol: 'CNTXG', inppod: d[1], inpdiv: 'F', inpdiv2: '', inpvvd: '', inptsd: '', inplpt: '', inpdpt: '', book: '', own: '', USRNAT: 'KR', nextSearch: '' } })).dma_search.vcursor || []).filter(x => x.VSL_CD_TAG == 'D' && !x.TS_PORT).map(x => row(x.VSL_NAME, x.VSLVOY.slice(4), x.EXPORT_DT, x.IMPORT_DT, x.ROT, x.VSL_CLOSE == 'F')) },
    SINOKOR: { gap: 8600, lanes: { cntsn_krpus: 'KRPUS', cntsn_krkan: 'KRKAN', cntsn_krptk: 'KRPTK' }, get: async (d, m) =>
      (await post('https://ebizapi.sinokor.co.kr/Schedule/PortToPort', { compcd: 'SNKO', token: '', bound: 'O', pol: 'CNTSN', pod: d, fmdt: m + '01', todt: last(m), nacd: 'KR' })).filter(x => !x.VSL2 && !/^PCI/.test(x.SVC1)).map(x => row(x.VSLNM1, x.VYG1, x.ETD1, x.ETA1, x.SVC1, x.AVAILBK != 'Y')) },
    PANCON: { gap: 3000, lanes: { krinc_cntsn: 'TXG', krinc_cnsha: 'SHA' }, get: async (d, m) =>
      ((await post('/pan/selectWeb201.pcl', { I_AS_DATE: m, I_AS_POL_CD: 'INC', I_AS_POL_CTR: 'KR', I_AS_POD_CD: d, I_AS_POD_CTR: 'CN', I_AS_IN_OUT_CD: 'O', I_PROGRESS_GUID: 'Web201', I_REQUEST_USER_ID: 'USER', I_REQUEST_IP_ADDRESS: '0.0.0.0', I_REQUEST_PROGRAM_ID: 'PMG', rd_apdpDate: 'O' })).schedule.O_RESULT_CURSOR || []).filter(x => x.TS == 'N' && x.POL_SKIP_YN != 'Y' && x.POD_SKIP_YN != 'Y').map(x => row(x.VSL_NM, x.EXP_VOY_NO, x.POL_ETD, x.POD_ETA, x.LINE_CD, x.CLOSED == 'CLOSED')) },
    PANOCEAN: { gap: 3000, lanes: { krinc_cnsha: 'CNSHA' }, get: async (d, m) =>
      ((await post('/HP2101/hp2101List.do', { searchParam: { scheduleFlag: 'TD', originCode: 'KRICH', destinCode: d, fromDate: m } })).dlt_schedList || []).filter(x => x.tsChk != 'Y' && /^\d{4}/.test(x.arrivalDate || '')).map(x => row(x.vslName, x.voy + x.bound, x.departureDate, x.arrivalDate, x.routeCode, x.closeChk == 'Y')) }
  };
  let S = null;
  window.sbRun = c => { const j = J[c]; S = { carrier: c, done: false, error: '', requests: 0, rows: {} };
    (async s => { try { for (const l in j.lanes) { const u = new Set(); for (const m of months) { if (s.requests) await wait(j.gap); s.requests++; (await j.get(j.lanes[l], m)).forEach(x => u.add(x)); } s.rows[l] = [...u]; } } catch (e) { s.error = String(e); } s.done = true; })(S); return 'started ' + c + ' ' + months; };
  window.sbState = () => S && JSON.stringify({ carrier: S.carrier, done: S.done, error: S.error, requests: S.requests, counts: Object.fromEntries(Object.entries(S.rows).map(([k, v]) => [k, v.length])), parts: Math.ceil(Object.values(S.rows).flat().length / 10) });
  window.sbOut = i => Object.entries(S.rows).flatMap(([l, v]) => v.map(x => l + '|' + S.carrier + '|' + x)).slice(i * 10, i * 10 + 10).join('\n');
  window.sbUse = text => { S = { carrier: '', done: true, error: '', requests: 0, rows: {} }; for (const x of text.split('\n').filter(Boolean)) { const a = x.split('|'); S.carrier = a[1]; (S.rows[a[0]] ||= []).push(a.slice(2).join('|')); } return sbState(); };
  // Compare with the published build/sb_raw.json: "ok" lines (count, excluded, checksum of upcoming sailings), "+" new or changed, "-" gone.
  window.sbDiff = async (part = 0) => {
    if (!S || !S.done || S.error) return 'NOT READY ' + (S ? S.error : '');
    const raw = await (await fetch('https://lxpantosfashion.co.kr/build/sb_raw.json?' + Date.now())).json(), out = [];
    const today = kst.toISOString().slice(0, 10), end = new Date(Date.parse(today) + 60 * 864e5).toISOString().slice(0, 10);
    for (const [lane, v] of Object.entries(S.rows)) {
      const old = {}, got = {}; let ex = 0;
      ((raw[lane][S.carrier] || {}).rows || []).forEach(r => old[r.vessel + '|' + r.voyage] = r);
      for (const x of v) { let [vs, vy, etd, eta, svc, c] = x.split('|'); vs = vs.toUpperCase().replace(/\s+/g, ' ').trim(); vy = vy.toUpperCase(); const k = vs + '|' + vy, tt = (Date.parse(eta) - Date.parse(etd)) / 864e5;
        if (etd > end || etd < today && !old[k]) continue; if (!(tt >= 1 && tt <= 10)) { ex++; continue; } got[k] = { etd, eta, svc, c }; }
      const up = Object.entries(got).filter(([, r]) => r.etd >= today).map(([k, r]) => [k, r.etd, r.eta, r.c].join('|')).sort(); let h = 0;
      for (const ch of up.join('\n')) h = (h * 31 + ch.charCodeAt(0)) % 1000000007;
      out.push(['ok', lane, S.carrier, up.length, ex, h].join('|'));
      for (const [k, r] of Object.entries(got)) { const o = old[k]; if (!o || o.etd != r.etd || o.eta != r.eta || +o.closed != +r.c) out.push(['+', lane, S.carrier, k, r.etd, r.eta, r.svc, r.c].join('|')); }
      for (const k in old) if (!got[k] && old[k].etd >= today) out.push(['-', lane, S.carrier, k].join('|'));
    }
    return out.slice(part * 11, part * 11 + 11).join('\n') + '\n(part ' + (part + 1) + ' of ' + Math.ceil(out.length / 11) + ')';
  };
  return 'ready';
})();
