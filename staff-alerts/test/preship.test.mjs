import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve: (s, c, n) => (s === 'cloudflare:sockets' ? { url: 'data:text/javascript,export const connect=()=>{}', shortCircuit: true } : n(s, c)) });
const { applyReport, mergeRows, sheetRows } = await import('../src/preship.js');

const now = Date.parse('2026-12-30T00:00:00Z');
const mk = (o = {}) => ({ vessel: 'A', voyage: '1W', pol: 'Busan', state: 'active', fileEtd: '2027-01-05', fileEta: '2027-01-20', ...o });
const rd = (o = {}) => ({ status: 'scheduled', voyage: '1W', etd: '2027-01-05 10:00', eta: '2027-01-20', ...o });

test('no mail when nothing moved, or only the hour did', () => {
  const t = mk();
  assert.deepEqual(applyReport(t, rd(), now), []);
  assert.deepEqual(applyReport(t, rd({ etd: '2027-01-05 18:00' }), now), []);
});
test('ETD slip is mailed once, also when a blocked day sits in between', () => {
  const t = mk();
  applyReport(t, rd(), now);
  assert.deepEqual(applyReport(t, rd({ status: 'blocked', etd: '', eta: '' }), now), []);
  assert.deepEqual(applyReport(t, rd({ etd: '2027-01-08' }), now), ['ETD 3일 지연: 01/05 → 01/08']);
  assert.deepEqual(applyReport(t, rd({ etd: '2027-01-08' }), now), []);
  assert.equal(t.first.etd, '2027-01-05');
});
test('differs from the file on the first check', () => assert.equal(applyReport(mk(), rd({ etd: '2027-01-04' }), now).length, 1));
test('no dates in the file: the first schedule is the baseline', () => {
  const t = mk({ fileEtd: '', fileEta: '' });
  assert.deepEqual(applyReport(t, rd(), now), []);
  assert.equal(applyReport(t, rd({ etd: '2027-01-06' }), now).length, 1);
});
test('voyage change and omitted port', () => {
  const t = mk();
  applyReport(t, rd(), now);
  assert.match(applyReport(t, rd({ voyage: '2W' }), now)[0], /항차 변경/);
  assert.match(applyReport(t, rd({ status: 'omitted' }), now)[0], /스킵/);
  assert.deepEqual(applyReport(t, rd({ status: 'omitted' }), now), []);
  assert.match(applyReport(t, rd({ voyage: '2W' }), now)[0], /다시/);
});
test('departure ends tracking, actual or 12 h past the schedule', () => {
  const a = mk(); applyReport(a, rd({ status: 'departed', atd: '2027-01-05 11:00' }), now); assert.equal(a.state, 'departed');
  const b = mk(); applyReport(b, rd({ etd: '2026-12-29 10:00' }), now); assert.equal(b.state, 'departed');
  const c = mk(); applyReport(c, rd({ etd: '2026-12-30 08:00' }), now); assert.equal(c.state, 'active');
});
test('not found: told on day 1, ends on day 5; blocked: told on day 3 only', () => {
  const t = mk(); const n = [1, 2, 3, 4, 5].map(() => applyReport(t, rd({ status: 'not_found' }), now).length);
  assert.deepEqual(n, [1, 0, 0, 0, 1]); assert.equal(t.state, 'not_found');
  const b = mk(); assert.deepEqual([1, 2, 3, 4].map(() => applyReport(b, rd({ status: 'blocked' }), now).length), [0, 0, 1, 0]);
  assert.equal(b.state, 'active');
});

test('re-uploading the list: known bookings stay, new ones are added, a changed vessel moves', () => {
  const row = (o) => ({ vessel: 'KMTC DUBAI', voyage: '2701W', carrier: 'KMTC', pod: 'Jebel Ali', etd: '2027-01-05', ...o });
  const all = [], e = [];
  let r = mergeRows(all, [row({ bookingNo: 'B1', cntr: 'C1' }), row({ bookingNo: 'B1', cntr: 'C2' }), row({ bookingNo: 'B2' })], 'a@x', e, now);
  assert.deepEqual([r.added, r.repeated, all.length, all[0].pol, all[0].refs[0].cntr], [2, 0, 1, 'Busan', 'C1, C2']);
  all[0].good = { etd: '2027-01-08', voyage: '2702W' };
  r = mergeRows(all, [row({ bookingNo: 'b1 ' }), row({ bookingNo: 'B2', voyage: '2702W' }), row({ bookingNo: 'B3' })], 'other@x', e, now);
  assert.deepEqual([r.added, r.repeated, r.moved.length], [1, 2, 0]);
  assert.equal(sheetRows(all).find((x) => x[0] === 'B1')[10], '2027-01-08');
  assert.match(sheetRows(all).find((x) => x[0] === 'B1')[12], /항차 2702W/);
  r = mergeRows(all, [row({ bookingNo: 'B3', vessel: 'HMM GDANSK', carrier: 'HMM' })], 'other@x', e, now);
  assert.deepEqual([r.added, r.moved.length, all[1].state, sheetRows(all).length], [0, 1, 'stopped', 3]);
  all[0].state = 'departed';
  r = mergeRows(all, [row({ bookingNo: 'B1' })], 'a@x', e, now);
  assert.deepEqual([r.added, r.repeated, e.length], [0, 1, 0]);
  mergeRows(all, [row({ bookingNo: 'B9', etd: '2026-11-01' })], 'a@x', e, now);
  assert.equal(e.length, 1);
});

test('KT&G-only carriers are accepted, unknown ones are not', () => {
  const e = [], rows = ['TS LINE', 'INTERASIA', 'ESL', 'COSCO', '두우', 'toString'].map((carrier, i) => ({ row: i, vessel: 'WAN HAI 372', carrier, bookingNo: 'K' + i, etd: '2027-01-05' }));
  assert.equal(mergeRows([], rows, '', e, now).added, 5);
  assert.deepEqual(e.map((x) => x.row), [5]);
});
