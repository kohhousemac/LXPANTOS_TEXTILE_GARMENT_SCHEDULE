#!/usr/bin/env python3
"""TIGER SCHEDULE (sungbum.html) data update.

Usage: python3 build/sb_update.py diff.txt [msk.json ...] [--today YYYY-MM-DD] [--force]

Files may be given in one run or in separate runs on the same day; run each carrier only once a day (New/Changed compare with its last run).
diff.txt  = the lines sbDiff() in build/sb_collect.js returned (ok|..., +|..., -|...); count and checksum are verified.
msk.json  = hand-read carriers (MSK, EAS):
{"<lane>": {"<CARRIER>": [{"vessel","voyage","etd":"YYYY-MM-DD","eta":"YYYY-MM-DD","service","closed":bool}]}}
Only put a lane/carrier in when its site was really read (an empty list means the site shows no direct sailing).
A lane/carrier that is missing keeps its previous rows. Per-carrier rows live in build/sb_raw.json; the page's
rows are written to build/data_sb. A carrier whose future sailings drop below 40% of last time is refused (--force to accept).
"""
import json, sys, datetime as D
from collections import Counter
from pathlib import Path
B = Path(__file__).resolve().parent
RAW, OUT = B / 'sb_raw.json', B / 'data_sb'
LANES = {'cntsn_krpus': ('Xingang', 'Busan'), 'cntsn_krkan': ('Xingang', 'Gwangyang'), 'cntsn_krptk': ('Xingang', 'Pyeongtaek'),
         'krinc_cntsn': ('Incheon', 'Xingang'), 'krinc_cnsha': ('Incheon', 'Shanghai')}
ALLOWED = {'cntsn_krpus': {'SINOKOR', 'EAS', 'KMTC', 'NAMSUNG', 'MSK', 'OOCL'}, 'cntsn_krkan': {'SINOKOR', 'EAS', 'KMTC', 'NAMSUNG', 'MSK'},
           'cntsn_krptk': {'SINOKOR'}, 'krinc_cntsn': {'PANCON', 'PANOCEAN'}, 'krinc_cnsha': {'PANCON', 'PANOCEAN'}}
WINDOW, KEEP, MIN_TT, MAX_TT = 60, 14, 1, 10
iso = D.date.fromisoformat
fmt = lambda s: iso(s).strftime('%m-%d (%a)')
key = lambda r: (r['vessel'], r['voyage'])

def clean(r):
    r = {'vessel': ' '.join(str(r['vessel']).upper().split()), 'voyage': str(r['voyage']).strip().upper(), 'etd': r['etd'], 'eta': r['eta'],
         'service': r.get('service') or '', 'closed': bool(r.get('closed'))}
    iso(r['etd']); iso(r['eta'])
    assert r['vessel'] and r['voyage'], r
    return r

def from_diff(text, raw, today):
    new, ok = {}, {}
    lines = [x.strip().split('|') for x in text.splitlines() if x.strip() and not x.startswith('(')]
    for a in lines:
        if a[0] == 'ok':
            ok[(a[1], a[2])] = a
            new.setdefault(a[1], {})[a[2]] = {key(r): r for r in raw[a[1]].get(a[2], {'rows': []})['rows']}
    for a in lines:
        if a[0] == 'ok': continue
        d = new[a[1]][a[2]]
        if a[0] == '-': del d[(a[3], a[4])]
        elif a[0] == '+': d[(a[3], a[4])] = {'vessel': a[3], 'voyage': a[4], 'etd': a[5], 'eta': a[6], 'service': a[7], 'closed': a[8] == '1'}
        else: sys.exit(f'bad line {a}')
    ex = {}
    for (lane, c), a in ok.items():
        up = sorted('|'.join([*k, r['etd'], r['eta'], str(int(r['closed']))]) for k, r in new[lane][c].items() if r['etd'] >= today.isoformat())
        h = 0
        for ch in '\n'.join(up): h = (h * 31 + ord(ch)) % 1000000007
        if (len(up), h) != (int(a[3]), int(a[5])): sys.exit(f'CHECK FAILED {lane} {c}: rows {len(up)}/{a[3]} checksum {h}/{a[5]} - read sbDiff again; nothing written')
        new[lane][c] = list(new[lane][c].values()); ex[(lane, c)] = int(a[4])
    return new, ex

def main():
    a = sys.argv[1:]; force = '--force' in a
    today = iso(a[a.index('--today') + 1]) if '--today' in a else D.datetime.now(D.timezone(D.timedelta(hours=9))).date()
    raw = json.loads(RAW.read_text(encoding='utf-8'))
    new, exc = {}, {}
    for f in a:
        if not f.endswith(('.txt', '.json')): continue
        text = Path(f).read_text(encoding='utf-8')
        n, e = (json.loads(text), {}) if text.lstrip().startswith('{') else from_diff(text, raw, today)
        for lane, cs in n.items(): new.setdefault(lane, {}).update(cs)
        exc.update(e)
    end, refused, done = today + D.timedelta(days=WINDOW), [], []
    for lane, cs in new.items():
        for c, rows in cs.items():
            if lane not in LANES or c not in ALLOWED[lane]:
                sys.exit(f'not allowed: {lane} {c}')
            old = raw[lane].get(c, {'rows': [], 'excluded': 0}); om = {key(r): r for r in old['rows']}
            got, ex = {}, exc.get((lane, c), 0)
            for r in map(clean, rows):
                if iso(r['etd']) > end: continue
                if iso(r['etd']) < today and key(r) not in om: continue
                if not MIN_TT <= (iso(r['eta']) - iso(r['etd'])).days <= MAX_TT: ex += 1; continue
                got[key(r)] = r
            was = sum(iso(r['etd']) >= today for r in old['rows']); now = sum(iso(r['etd']) >= today for r in got.values())
            if was >= 5 and now < was * .4 and not force:
                refused.append(f'{lane} {c}: {was} -> {now}'); continue
            for k, r in got.items():
                o = om.get(k)
                if not o: r['status'] = 'new'; continue
                ch = [f for f in ('etd', 'eta') if o[f] != r[f]]
                r['status'] = 'changed' if ch else 'unchanged'
                if ch: r['prevEtd'], r['prevEta'] = o['etd'], o['eta']
            for k, o in om.items():  # sailed ones stay until arrival + 14 days even after the carrier drops them
                if k not in got and iso(o['etd']) < today: got[k] = dict(o, status='unchanged')
            raw[lane][c] = {'checked': today.isoformat(), 'excluded': ex, 'rows': sorted(got.values(), key=lambda r: (r['etd'], r['eta'], r['vessel']))}
            done.append((lane, c))
    meta = []
    for lane, (pol, pod) in LANES.items():
        m = {}
        for c, v in raw[lane].items():
            v['rows'] = [r for r in v['rows'] if iso(r['eta']) + D.timedelta(days=KEEP) >= today]
            if (lane, c) not in done and v['checked'] != today.isoformat():
                for r in v['rows']:
                    r['status'] = 'unchanged'; r.pop('prevEtd', None); r.pop('prevEta', None)
            for r in v['rows']: m.setdefault((r['etd'], r['eta'], r['vessel'], r['voyage']), []).append((c, r))
        out = []
        for (etd, eta, vs, vy), g in sorted(m.items()):
            g.sort(key=lambda x: x[0]); names = [c for c, _ in g]; cl = [c for c, r in g if r['closed']]
            sailed = iso(etd) < today; ch = next((r for _, r in g if r['status'] == 'changed'), None)
            p = (ch['prevEtd'], ch['prevEta']) if ch else (etd, eta); tt = (iso(eta) - iso(etd)).days; ptt = (iso(p[1]) - iso(p[0])).days
            st = 'changed' if ch else 'new' if all(r['status'] == 'new' for _, r in g) else 'departed' if sailed else 'unchanged'
            fields = ([] if not ch else [f for f, x, y in (('etd', p[0], etd), ('eta', p[1], eta), ('tt', ptt, tt)) if x != y])
            out.append({'carrier': ' / '.join(names), 'vessel': vs, 'voyage': vy, 'service': g[0][1]['service'], 'etd': fmt(etd), 'eta': fmt(eta), 'tt': tt,
                        'closedCarriers': ' / '.join(cl) or None, 'bookingClosed': len(cl) == len(names), 'altDates': None,
                        'prevEtd': fmt(p[0]), 'prevEta': fmt(p[1]), 'prevTt': ptt, 'status': st, 'changedFields': fields})
        (OUT / f'{lane}.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
        n = Counter(r['status'] for r in out)
        meta.append({'routeId': lane, 'label': f'{pol} → {pod}', 'pol': pol, 'pod': pod, 'group': 'sb', 'updateDate': today.strftime('%m/%d'), 'newCount': n['new'],
                     'changedCount': n['changed'], 'excludedCount': sum(v['excluded'] for v in raw[lane].values()), 'vesselCount': len(out)})
        print(lane, 'rows', len(out), 'new', n['new'], 'changed', n['changed'], {c: (v['checked'], len(v['rows'])) for c, v in raw[lane].items()})
        for r in out:
            if r['status'] == 'changed': print('   changed', r['carrier'], r['vessel'], r['voyage'], r['prevEtd'], r['prevEta'], '->', r['etd'], r['eta'])
    if done or force:
        (OUT / 'route_meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding='utf-8')
    hol = json.loads((B / 'data' / 'holidays.json').read_text(encoding='utf-8'))
    (OUT / 'holidays.json').write_text(json.dumps([h for h in hol if h.get('code') in ('KR', 'CN')], ensure_ascii=False, indent=1), encoding='utf-8')
    RAW.write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding='utf-8')
    for x in refused: print('REFUSED (kept old rows)', x)

if __name__ == '__main__':
    main()
