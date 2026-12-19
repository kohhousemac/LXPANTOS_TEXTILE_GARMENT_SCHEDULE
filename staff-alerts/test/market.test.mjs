import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanRow, upsert, rowKey, isoWeek } from '../src/market-core.js';

const lanes = { cnsha_vnsgn: { label: 'Shanghai → Ho Chi Minh', terms: 'CY-CY' }, cnsha_docau: { label: 'Shanghai → Caucedo', terms: 'CY-DOOR' } };

test('isoWeek matches the weekly Asia labels', () => {
  assert.equal(isoWeek('2026-11-02'), 45);
  assert.equal(isoWeek('2026-09-14'), 38);
  assert.equal(isoWeek('2026-12-14'), 51);
});

test('monthly and dated rows', () => {
  const [m] = cleanRow({ routeId: 'cnsha_vnsgn', period: '2026-12', ft40: '2,300' }, lanes, 'a@lxpantos.com', 'T');
  assert.deepEqual([m.date, m.note, m.ft40, m.terms], ['2026-12-01', '12월', 2300, 'CY-CY']);
  const [w] = cleanRow({ routeId: 'cnsha_docau', period: '2026-12-14', ft40: 13300, carrier: 'cma cgm' }, lanes, 'a', 'T');
  assert.deepEqual([w.date, w.note, w.carrier, w.terms], ['2026-12-14', 'W51', 'CMA CGM', 'CY-DOOR']);
});

test('bad rows are refused', () => {
  assert.match(cleanRow({ routeId: 'xxxxx_yyyyy', period: '2026-12', ft40: 1 }, lanes, 'a')[1], /Unknown lane/);
  assert.match(cleanRow({ routeId: 'cnsha_vnsgn', period: '2026-13', ft40: 1 }, lanes, 'a')[1], /Period/);
  assert.match(cleanRow({ routeId: 'cnsha_vnsgn', period: '2026-02-30', ft40: 1 }, lanes, 'a')[1], /Period/);
  assert.match(cleanRow({ routeId: 'cnsha_vnsgn', period: '2026-12', ft40: 'abc' }, lanes, 'a')[1], /40ft/);
  assert.match(cleanRow({ routeId: 'cnsha_vnsgn', period: '2026-12', ft40: 200000 }, lanes, 'a')[1], /40ft/);
});

test('upsert replaces the same lane + date + carrier', () => {
  const a = { routeId: 'cnsha_vnsgn', date: '2026-12-14', ft40: 2000 };
  const b = { routeId: 'cnsha_vnsgn', date: '2026-12-14', ft40: 2100 };
  const c = { routeId: 'cnsha_vnsgn', date: '2026-12-14', carrier: 'MSC', ft40: 2200 };
  const out = upsert([a], [b, c]);
  assert.equal(out.length, 2);
  assert.equal(out.find((r) => rowKey(r) === rowKey(a)).ft40, 2100);
});
