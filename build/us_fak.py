"""US FAK mail spreadsheet -> market_rate_40 rows for the USA lanes.

    python3 build/us_fak.py <xlsx> [--asof 2026-11] [--out build/data/market_rate_40.json]

Reads the 셀링 sheet (40ft column only is published) (LX Pantos selling spot rate; 바잉 = carrier buying cost, never published).
Columns: 월 | POL | POD | CARRIER | 20' | 40' | 45'. One row per month/lane/carrier.
POL Haiphong / Ho Chi Minh / Jakarta (with or without "VTN, " / "IDN, " prefix);
POD New York -> <pol>_usnyc, Los Angeles or Long Beach -> the lane's West Coast table.
Semarang has no lane and is skipped. Rows already in the file for the same
(routeId, period, carrier) are replaced; other months are kept, so each new mail just adds
or corrects months. Prints a short summary.
"""
import argparse
import json
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
POL = {'haiphong': 'vnhph', 'hochiminh': 'vnsgn', 'ho chi minh': 'vnsgn', 'jakarta': 'idjkt'}
POLN = {'vnhph': 'Haiphong', 'vnsgn': 'Ho Chi Minh', 'idjkt': 'Jakarta'}
WEST = {'vnhph': 'vnhph_uslax', 'vnsgn': 'vnsgn_uslgb', 'idjkt': 'idjkt_uslgb'}
CAR = {'WAN HAI': 'WHL', 'CMA': 'CMA CGM', 'MAERSK': 'MSK', 'HAPAG': 'HPL', 'HAPAG-LLOYD': 'HPL', 'YANG MING': 'YML'}


def num(v):
    return int(v) if isinstance(v, (int, float)) and v > 0 else None


def parse(xlsx, asof):
    ay, am = map(int, asof.split('-'))
    wb = openpyxl.load_workbook(xlsx, data_only=True)
    ws = next((w for w in wb if '셀링' in w.title), None)
    if ws is None:
        raise SystemExit('셀링 sheet not found: ' + ', '.join(w.title for w in wb))
    out, skipped = [], set()
    for r in ws.iter_rows(min_row=3, values_only=True):
        m, pol, pod, car, f20, f40, f45 = (list(r) + [None] * 7)[:7]
        if not m or not pol or not car:
            continue
        p = str(pol).split(',')[-1].strip().lower()
        p = POL.get(p)
        d = str(pod or '').strip().lower()
        if not p or d not in ('new york', 'los angeles', 'long beach'):
            skipped.add((str(pol), str(pod)))
            continue
        if not num(f40):
            continue
        mo = int(str(m).replace('월', '').strip())
        year = ay if mo <= am else ay - 1  # months after the mail month belong to last year
        rid = p + '_usnyc' if d == 'new york' else WEST[p]
        out.append({'routeId': rid, 'label': f"{POLN[p]} → {'New York' if d == 'new york' else 'LA / Long Beach'}",
                    'terms': 'CY-CY', 'period': f'{year}-{mo:02d}', 'date': f'{year}-{mo:02d}-01',
                    'ft40': num(f40),  # 40ft only (20'/45' not published)
                    'carrier': CAR.get(str(car).strip().upper(), str(car).strip()), 'pod': str(pod).strip(),
                    'note': f'{mo}월', 'source': 'US FAK'})
    return out, skipped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('xlsx')
    ap.add_argument('--asof', default=__import__('datetime').date.today().strftime('%Y-%m'), help='mail month YYYY-MM (default: this month)')
    ap.add_argument('--out', default=str(ROOT / 'build' / 'data' / 'market_rate_40.json'))
    a = ap.parse_args()
    new, skipped = parse(a.xlsx, a.asof)
    path = Path(a.out)
    rows = json.loads(path.read_text(encoding='utf-8'))
    keys = {(r['routeId'], r['period'], r['carrier']) for r in new}
    kept = [r for r in rows if not (r.get('source') == 'US FAK' and (r['routeId'], r['period'], r.get('carrier')) in keys)]
    path.write_text(json.dumps(kept + new, ensure_ascii=False, indent=1), encoding='utf-8')
    last = max(r['period'] for r in new) if new else '-'
    print(f'US FAK rows: {len(new)} (latest month {last}); file now {len(kept) + len(new)} rows')
    for rid in sorted({r['routeId'] for r in new}):
        lm = [r for r in new if r['routeId'] == rid and r['period'] == last]
        print(' ', rid, ', '.join(f"{r['carrier']} ${r['ft40']:,}" for r in sorted(lm, key=lambda r: r['ft40'])))
    if skipped:
        print('  skipped (no lane):', sorted(skipped))


if __name__ == '__main__':
    main()
