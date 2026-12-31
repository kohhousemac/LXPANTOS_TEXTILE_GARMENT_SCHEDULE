#!/usr/bin/env python3
"""Assemble the static homepage (index.html) for lxpantosfashion.co.kr.

Inputs:
  build/src/*            page pieces (CSS, d3, scripts, logo)
  build/data/<id>.json   one JSON file per dataset (array of row objects)
Output:
  index.html at repo root
"""
import json, re, sys, html, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'build' / 'src'
DATA = ROOT / 'build' / 'data'

def rd(name):
    return (SRC / name).read_text(encoding='utf-8')

# ---------------------------------------------------------------- lanes
PORT = {'hcm': 'Ho Chi Minh', 'hph': 'Haiphong', 'dad': 'Da Nang', 'jkt': 'Jakarta', 'srg': 'Semarang',
        'pus': 'Busan', 'inc': 'Incheon', 'sha': 'Shanghai', 'skk': 'Shekou', 'ngb': 'Ningbo',
        'kel': 'Keelung', 'hkg': 'Hong Kong', 'nsa': 'Nansha', 'ist': 'Istanbul',
        'lax': 'Los Angeles', 'lgb': 'Long Beach', 'nyc': 'New York'}

ASIA = [  # (pol code, [(pod code, route id), ...]) — same order as the dashboard
    ('hcm', [('jkt', 'vnsgn_idjkt'), ('srg', 'vnsgn_idsrg'), ('pus', 'vnsgn_krpus'), ('inc', 'vnsgn_krinc'), ('sha', 'vnsgn_cnsha')]),
    ('hph', [('jkt', 'vnhph_idjkt'), ('pus', 'vnhph_krpus'), ('inc', 'vnhph_krinc'), ('sha', 'vnhph_cnsha')]),
    ('dad', [('sha', 'vndad_cnsha')]),
    ('jkt', [('hph', 'idjkt_vnhph'), ('sha', 'idjkt_cnsha'), ('inc', 'idjkt_krinc'), ('pus', 'idjkt_krpus')]),
    ('sha', [('hph', 'cnsha_vnhph'), ('hcm', 'cnsha_vnsgn'), ('pus', 'cnsha_krpus'), ('inc', 'cnsha_krinc')]),
    ('ngb', [('hph', 'cnngb_vnhph'), ('hcm', 'cnngb_vnsgn')]),
    ('skk', [('hcm', 'cnshk_vnsgn'), ('inc', 'cnshk_krinc'), ('pus', 'cnshk_krpus')]),
    ('nsa', [('hcm', 'cnnsa_vnsgn')]),
    ('kel', [('hcm', 'twkel_vnsgn'), ('hph', 'twkel_vnhph')]),
    ('hkg', [('hph', 'hkhkg_vnhph'), ('hcm', 'hkhkg_vnsgn'), ('jkt', 'hkhkg_idjkt')]),
    ('pus', [('hcm', 'krpus_vnsgn'), ('jkt', 'krpus_idjkt')]),
    ('inc', [('hph', 'krinc_vnhph')]),
]

PC_IDS = {'cnsha_vnhph', 'cnsha_vnsgn', 'cnshk_vnsgn', 'hkhkg_vnhph', 'hkhkg_vnsgn', 'hkhkg_idjkt', 'krpus_vnsgn', 'krpus_idjkt', 'idjkt_vnhph', 'vnsgn_idjkt'}
PC_PANEL = '''        <div class="lx-pc-wrap"><p class="lx-mkt-title">Port call schedule<span class="lx-mkt-sub">모선별 기항 일정 · 표의 행을 누르면 바뀝니다</span></p><div class="lx-pc dash-skeleton" data-draw="pc-{route}" data-source="port_calls_asia"></div></div>'''

MKT_PANEL = '''        <div class="lx-mkt-wrap"><p class="lx-mkt-title">Market rate<span class="lx-mkt-sub">40ft · USD · CY-CY · LX Pantos rate</span></p><div class="lx-mkt dash-skeleton" data-draw="mkt-{route}" data-source="market_rate_40"></div></div>'''
# Lanes without market rates yet get the panel hidden: it appears once an admin enters a rate on the
# staff page (vessel-alert.pages.dev, GET /api/mkt/public is laid over market_rate_40 in mkt.html).
MKT_PANEL_US = MKT_PANEL.replace('40ft · USD · CY-CY · LX Pantos rate', '40ft · USD · 선사별 US FAK(SPOT) · 월별 · LX Pantos rate')
def _mkt_ids():
    try: return {r.get('routeId') for r in json.loads((DATA / 'market_rate_40.json').read_text(encoding='utf-8'))}
    except Exception: return set()
MKT_IDS = _mkt_ids()

LANE_NOTES = {
    'cntsn_krkan': '직항이라도 다른 항구를 돌아 16일 이상 걸리는 항차는 제외했습니다.',
    'cntsn_krptk': '선사 화면의 도착일이 출항일보다 빠르거나 같은 항차는 제외했습니다.',
    'krpus_uslgb': 'HMM·YML: PS6(→Los Angeles)·MP2(→Long Beach) / SM: CPX(→Long Beach) · 공동운항은 운항선사 일정 기준, 다른 선사 일정은 선사 태그에 마우스',
    'krpus_usoak': 'HMM·YML: PS6·MP2 · 공동운항은 운항선사 일정 기준',
    'krpus_ussea': 'SM: PNS',
    'krpus_usnyc': 'HMM·YML: EC1·EC2 / ZIM: ZNS(ZIM North Star) · 공동운항은 운항선사 일정 기준',
    'krpus_ussav': 'HMM·YML: EC1·EC2 / ZIM: ZCP · 공동운항은 운항선사 일정 기준',
    'krpus_usbal': 'ZIM: ZCP·ZNS(ZIM North Star) · 현재 부산발 ZCP 볼티모어 기항 없음',
    'cnsha_docau': 'CMA CGM PEX2 · 운항사 항차 상세(Voyage detail) 기준 · 상해·셔커우 모두 기항, 태평양 → 파나마 운하(Balboa → Manzanillo PA) 경유',
    'cnsha_gtpqz': 'WHL(완하이) AS2·ASA · 완하이 모선 추적 매일 수집 기준',
    'cnngb_gtpqz': 'WHL(완하이) AS2·ASA · 완하이 모선 추적 매일 수집 기준 · 닝보 SKIP 항차는 제외',
    'cnshk_gtpqz': 'WHL(완하이) ASA · 완하이 모선 추적 매일 수집 기준 · 셔커우 SKIP 항차는 제외',
    'twkhh_gtpqz': 'WHL(완하이) ASA · 완하이 모선 추적 매일 수집 기준 · 카오슝 SKIP 항차는 제외',
    'cnshk_docau': 'CMA CGM PEX2 · 운항사 항차 상세(Voyage detail) 기준 · 셔커우 선적, 상해·부산 등 기항 후 파나마 운하 경유',
    'vnhph_uslax': 'MSC PEARL 직항(West Basin) + WHL AP1 직항',
    'vnhph_usnyc': 'MSC AMERICA SERVICE 직항(Port Newark) + CMA CGM TWS 직항(Maher) · 환적편 제외 (WHL은 셔커우 환적만 있어 미포함)',
    'vnsgn_uslgb': 'MSC SENTOSA 직항 → Long Beach(Pier T, 선적 Vung Tau) + WHL AP1 직항 → Los Angeles(선적 Cai Mep)',
    'vnsgn_usnyc': 'MSC AMERICA SERVICE 직항(Port Newark) + CMA CGM CBX 직항(호치민 Binh Duong 바지 → Vung Tau Gemalink 선적, Bayonne)',
    'idjkt_uslgb': 'MSC만 · 환적: KOALA(상해 T/S) / PERTIWI(싱가포르 T/S) · 선명은 본선(모선) 기준, 환적항은 기항 일정에 「환적」으로 표시 · MSC에 자카르타→LA 노선 없음',
    'idjkt_usnyc': 'MSC만 · 싱가포르 환적(PERTIWI·SEAHORSE·SEAGULL → AMERICA SERVICE) · 선명은 본선(모선) 기준',
    'khpnh_uslgb': 'MSC만 · 프놈펜 바지 → Vung Tau 환적 → SENTOSA 본선 · 선명은 본선 기준',
    'khpnh_usnyc': 'MSC만 · 프놈펜 바지 → Vung Tau 환적 → AMERICA SERVICE 본선 · ZIM EMERALD 공동운항편은 기존 호치민/하이퐁 기준과 동일하게 제외',
    'cnngb_vnhph': 'SITC 직항 · SITC 확정 일정(CTD/CTA) 기준',
    'cnngb_vnsgn': 'SITC 직항 · SITC 확정 일정(CTD/CTA) 기준',
    'krinc_vnhph': 'PANOCEAN · 흥아 · 동진 · SM상선 · SITC 직항 · 출항 토~화만 · 상해·닝보 기항 항차 제외 · ⛔ = 선사 스케줄에서 부킹 불가(빨간색)',
}

USA = [('ushph', 'Haiphong', [('la', 'vnhph_uslax'), ('nyc', 'vnhph_usnyc')]),
       ('ushcm', 'Ho Chi Minh (Vung Tau)', [('la', 'vnsgn_uslgb'), ('nyc', 'vnsgn_usnyc')]),
       ('usjkt', 'Jakarta', [('la', 'idjkt_uslgb'), ('nyc', 'idjkt_usnyc')]),
       ('uspnh', 'Phnom Penh', [('la', 'khpnh_uslgb'), ('nyc', 'khpnh_usnyc')]),
       ('uspus', 'Busan', [('la', 'krpus_uslgb'), ('oak', 'krpus_usoak'), ('sea', 'krpus_ussea'), ('nyc', 'krpus_usnyc'), ('sav', 'krpus_ussav'), ('bal', 'krpus_usbal')])]
USA_IDS = [r for _, _, pods in USA for _, r in pods]
USA_POD = {'la': 'LA / Long Beach', 'nyc': 'New York', 'oak': 'Oakland', 'sea': 'Seattle', 'sav': 'Savannah', 'bal': 'Baltimore'}
USA_PODNAME = {'uslax': 'Los Angeles', 'uslgb': 'Long Beach', 'usnyc': 'New York', 'usoak': 'Oakland', 'ussea': 'Seattle', 'ussav': 'Savannah', 'usbal': 'Baltimore'}
USA_POLNAME = {'vnhph': 'Haiphong', 'vnsgn': 'Ho Chi Minh', 'idjkt': 'Jakarta', 'khpnh': 'Phnom Penh', 'krpus': 'Busan'}
CALLING_ORDER = set()  # Calling Order column removed 2026-11-10 (port-call panel shows every call)
BW_SUB = {
    'cnshk_vnsgn': '완하이 모선 실측 입항(ETA)→접안(ETB) · 서커우~호치민 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수',
    'twkel_vnsgn': '완하이 모선 실측 입항(ETA)→접안(ETB) · 가오슝~호치민 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수',
    'twkel_vnhph': '완하이 모선 실측 입항(ETA)→접안(ETB) · 가오슝~하이퐁 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수',
}
for _r in ('vnsgn_idjkt', 'vnsgn_cnsha', 'vnhph_idjkt', 'vnhph_cnsha', 'idjkt_vnhph', 'cnsha_vnhph', 'cnsha_vnsgn'):
    BW_SUB[_r] = 'SITC 모선 실측 입항(ATA)→접안(ATB) · 이 구간 출발항~도착항 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수'
# 2026-12-04 user: "다 실측해서 넣어야지" — Shanghai / Busan / Incheon import lanes
BW_SUB['vndad_cnsha'] = 'SITC 모선 실측 입항(ATA)→접안(ATB) · 이 구간 출발항~도착항 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수'
BW_SUB['idjkt_cnsha'] = 'SITC 모선 실측 · 상해항 입항(ATA)→접안(ATB) · 이 구간 선사(남성·시노코·흥아)는 실측 비공개라 같은 기간 상해 입항 SITC 전 모선 기준 · 최근 60일'
for _r in ('vnsgn_krpus', 'vnhph_krpus', 'idjkt_krpus', 'cnsha_krpus', 'cnshk_krpus'):
    BW_SUB[_r] = 'PORT-MIS 실측(해수부) · 이 구간 모선의 부산항 입항→접안 · 정박지 대기 없이 바로 접안하면 0일 · 최근 60일'
for _r in ('vnsgn_krinc', 'vnhph_krinc', 'idjkt_krinc', 'cnsha_krinc', 'cnshk_krinc'):
    BW_SUB[_r] = 'PORT-MIS 실측(해수부) · 이 구간 모선의 인천항 입항→접안 · 정박지 대기 없이 바로 접안하면 0일 · 최근 60일'
# 2026-12-25 user: "다른 곳은 여기에 이렇게 배치 한거 아녔어?" — move the old bottom strip lanes into the side panel.
for _r, _p in (('krpus_vnsgn', '호치민'), ('hkhkg_vnsgn', '호치민'), ('hkhkg_vnhph', '하이퐁'), ('krpus_idjkt', '자카르타'), ('hkhkg_idjkt', '자카르타')):
    BW_SUB[_r] = f'SITC 모선 실측 · {_p}항 입항(ATA)→접안(ATB) · 이 구간 선사는 실측 비공개라 같은 기간 {_p} 입항 SITC 전 모선 기준 · 최근 60일'
# 2026-12-25 user: "전부 같은 배치를 하게 해줘" — every lane gets the berthing-wait card in the side panel.
for _r in ('cnngb_vnhph', 'cnngb_vnsgn'):
    BW_SUB[_r] = 'SITC 모선 실측 입항(ATA)→접안(ATB) · 이 구간 출발항~도착항 사이 기항만 · 최근 60일 · 막대 옆: 최대 대기·기항 수'
POD_KO = {'vnsgn': '호치민', 'vnhph': '하이퐁', 'idjkt': '자카르타', 'cnsha': '상해'}
ROUTE_SUB = '기항 순서(출발항→경유→도착항)별 항구 접안 대기 · 같은 기간 그 항구 입항 전 모선 실측(부산·인천 PORT-MIS, 그 외 SITC·완하이) · 최근 60일 · 실측 없는 항구는 생략'
LANE_MODE = {'cnshk_vnsgn', 'twkel_vnsgn', 'twkel_vnhph', 'vnsgn_idjkt', 'vnsgn_cnsha', 'vnhph_idjkt', 'vnhph_cnsha',
             'idjkt_vnhph', 'cnsha_vnhph', 'cnsha_vnsgn', 'vndad_cnsha', 'cnngb_vnhph', 'cnngb_vnsgn'}
for _r in list(BW_SUB):
    if _r not in LANE_MODE:
        BW_SUB[_r] = ROUTE_SUB
def bw_sub_default(route):
    return ROUTE_SUB
BW_PANEL = '''        <div class="lx-mkt-wrap"><p class="lx-mkt-title">Port berthing wait<span class="lx-mkt-sub">{sub}</span></p><div class="lx-bw dash-skeleton" data-draw="bw-{route}" data-source="{log} {route}"></div></div>'''
BERTH_MINI = set()  # 2026-12-25: bottom strip retired; berthing wait lives in the side panel

TT = {}  # routeId -> average transit stats (tt_stats.py), filled in main()

def tt_line(route):
    v = TT.get(route)
    if not v:
        return ''
    md = v['first'][5:].replace('-', '.')
    parts = [f'<b>{v["avg"]:.1f}일</b>']
    if len(v['carriers']) > 1:
        parts.append(' · '.join(f'{c} {a:.1f}일' for c, a, _ in v['carriers']))
    few = ' · 표본 적음' if v['n'] < 3 else ''
    return (f'        <p class="lx-tt-avg">평균 항해일수(T/T) {parts[0]}'
            + (f'<span class="lx-tt-by">{parts[1]}</span>' if len(parts) > 1 else '')
            + f'<span class="lx-tt-sub">최근 2개월 출항 {v["n"]}항차 · {md}~ · 범위 {v["min"]:.0f}~{v["max"]:.0f}일{few}</span></p>\n')

def lane_page(page_id, tab_id, pod, route, pol_name, pod_name, hidden):
    h = ' hidden' if hidden else ''
    return f'''
    <section class="lx-page" id="{page_id}" data-pod="{pod}" role="tabpanel" aria-labelledby="{tab_id}"{h}>
      <div class="lx-toolbar">
        <label class="lx-toggle">
          <input type="checkbox" class="lx-only-changes">
          <span>Show only new &amp; changed sailings</span>
        </label>
      </div>
      <section class="lx-lane" aria-labelledby="lane-{route}-h">
        <div class="lx-lane-head">
          <div class="lx-lane-head-left">
            <h2 id="lane-{route}-h"><span>{pol_name}</span><span class="lx-arrow">→</span><span>{pod_name}</span></h2>
            <span class="lx-code">{route.split("_")[0].upper()} <i>→</i> {route.split("_")[1].upper()}</span>
            <div class="lx-badges dash-skeleton" data-draw="badges-{route}" data-source="route_meta">—</div>
          </div>
          <button type="button" class="lx-btn lx-btn-sm lx-copy-table" data-route="{route}">Copy</button>
        </div>
{tt_line(route)}{('        <p class="lx-lane-note">' + LANE_NOTES[route] + '</p>') if route in LANE_NOTES else ''}
        <div class="lx-table-wrap">
          <table class="lx-table" aria-label="{pol_name} to {pod_name} sailing schedule">
            <thead><tr><th>Carrier</th><th>Vessel</th><th>Voyage</th><th>ETD</th><th>ETA</th><th>T/T</th><th>Stage</th>{'<th>Calling Order</th>' if route in CALLING_ORDER else ''}</tr></thead>
            <tbody class="dash-skeleton" data-draw="rows-{route}" data-source="{route}"></tbody>
          </table>
        </div>
{PC_PANEL.format(route=route) if not route.startswith(('krpus_trist', 'krpus_eg')) else ''}
{(MKT_PANEL_US if route in USA_IDS else MKT_PANEL).format(route=route) if route in MKT_IDS else MKT_PANEL.format(route=route).replace('<div class="lx-mkt-wrap">', '<div class="lx-mkt-wrap" data-mkt-optional style="display:none">', 1)}
{BW_PANEL.format(route=route, sub=BW_SUB[route], log='sitc_berth_log whl_berth_log kr_berth_log port_calls_asia') if route in BW_SUB else BW_PANEL.format(route=route, sub=bw_sub_default(route), log='sitc_berth_log whl_berth_log kr_berth_log port_calls_asia') if not route.endswith(('gtpqz', 'docau')) else ''}
{('        <div class="lx-berth-mini dash-skeleton" data-draw="berthmini-' + route + '" data-source="berthing_wait"></div>') if route in BERTH_MINI else ''}
      </section>
    </section>
'''

LOCODE = {'egdam': 'dam', 'egsok': 'sok', 'egaly': 'aly', 'egpsd': 'psd', 'vnsgn': 'hcm', 'vnhph': 'hph', 'vndad': 'dad', 'idjkt': 'jkt', 'idsrg': 'srg', 'krpus': 'pus', 'krinc': 'inc',
          'cnsha': 'sha', 'cnshk': 'skk', 'cnnsa': 'nsa', 'cnngb': 'ngb', 'twkel': 'kel', 'hkhkg': 'hkg', 'trist': 'ist',
          'uslax': 'lax', 'uslgb': 'lgb', 'usnyc': 'nyc'}
PORT_LOCODE_NAME = {'hcm': 'Ho Chi Minh', 'hph': 'Haiphong', 'dad': 'Da Nang', 'jkt': 'Jakarta', 'srg': 'Semarang', 'pus': 'Busan', 'inc': 'Incheon',
                    'sha': 'Shanghai', 'skk': 'Shekou', 'nsa': 'Nansha', 'ngb': 'Ningbo', 'kel': 'Keelung', 'hkg': 'Hong Kong', 'ist': 'Istanbul',
                    'lax': 'Los Angeles', 'lgb': 'Long Beach', 'nyc': 'New York'}

def merge_new_lanes():
    """Add lanes that exist in route_meta but not yet in ASIA (new lanes added on the dashboard)."""
    try:
        meta = json.loads((DATA / 'route_meta.json').read_text(encoding='utf-8'))
    except Exception:
        return
    known = {r for _, pods in ASIA for _, r in pods} | {r for _, pods in MED for _, r in pods}
    for row in meta:
        rid = row.get('routeId', '')
        if rid in known or row.get('group') in ('med', 'us', 'ca') or not (DATA / f'{rid}.json').exists():
            continue
        a, _, b = rid.partition('_')
        pol, pod = LOCODE.get(a), LOCODE.get(b)
        if not pol or not pod:
            print('skip unknown lane', rid); continue
        for i, (p, pods) in enumerate(ASIA):
            if p == pol:
                pods.append((pod, rid)); break
        else:
            ASIA.append((pol, [(pod, rid)]))
        print('auto-added lane', rid)

POL_ROW2 = ['sha', 'ngb', 'skk', 'nsa', 'kel', 'hkg']  # Asia POL tabs shown on the second row
COUNTRY = {'hcm': 0, 'hph': 0, 'dad': 0, 'jkt': 1, 'srg': 1, 'sha': 2, 'ngb': 2, 'skk': 2, 'nsa': 2, 'hkg': 2, 'pus': 3, 'inc': 3, 'lax': 4, 'lgb': 4, 'nyc': 5}
KR_ORDER = {'pus': 0, 'inc': 1}

BUSAN_NOTE = '''
    <p class="lx-pol-note">부산발 스케줄은 출항일(ETD)이 <b>토·일·월·화</b> 4일간인 항차만 확인하여 업데이트합니다.</p>'''

def asia_markup():
    # POD order inside each POL: Vietnam → Indonesia → China → Korea
    pols = ASIA  # dashboard order (no re-sorting)
    out = ['''
  <section class="lx-group" id="net-asia" data-net="asia" role="tabpanel" aria-labelledby="tab-net-asia">
  <div class="lx-group">
    <button type="button" class="lx-btn lx-btn-sm" id="lx-copy-all-asia" style="align-self: flex-start;">Copy all (Asia network)</button>
  </div>
  <div class="lx-infostrip">
  <div class="lx-group" id="lx-holidays-group">
    <p class="lx-group-label">🗓️ Upcoming holidays · 45일 이내 (ID · VN · KR · TW · CN)</p>
    <div class="lx-holidays" id="lx-holidays" data-draw="holidays-banner" data-source="holidays" aria-label="Upcoming Asia port-country holidays"></div>
  </div>
  </div>

  <div class="lx-group">
    <p class="lx-group-label">POL</p>
    <nav class="lx-nav lx-nav-2row" role="tablist" aria-label="Departure port">''']
    # 2026-12-04 user: two rows — China / Taiwan / Hong Kong ports on the second row
    row2 = [p for p in POL_ROW2 if any(p == q for q, _ in pols)]
    order = [p for p, _ in pols if p not in row2] + row2
    for pol in order:
        if row2 and pol == row2[0]:
            out.append('      <span class="lx-nav-break" aria-hidden="true"></span>')
        sel = 'true' if pol == pols[0][0] else 'false'
        out.append(f'      <button class="lx-nav-btn" id="tab-pol-{pol}" role="tab" aria-selected="{sel}" aria-controls="polgroup-{pol}" data-pol="{pol}">{PORT[pol]}</button>')
    out.append('    </nav>\n  </div>')
    for i, (pol, pods) in enumerate(pols):
        h = ' hidden' if i else ''
        out.append(f'''
  <section class="lx-group" id="polgroup-{pol}" data-pol="{pol}" role="tabpanel" aria-labelledby="tab-pol-{pol}"{h}>{BUSAN_NOTE if pol == 'pus' else ''}
    <p class="lx-group-label">POD</p>
    <nav class="lx-subnav" role="tablist" aria-label="Destination port (ex {PORT[pol]})">''')
        for j, (pod, _) in enumerate(pods):
            sel = 'true' if j == 0 else 'false'
            out.append(f'      <button class="lx-subnav-btn" id="tab-pod-{pol}-{pod}" role="tab" aria-selected="{sel}" aria-controls="page-{pol}-{pod}" data-pod="{pod}">{PORT[pod]}</button>')
        out.append('    </nav>')
        for j, (pod, route) in enumerate(pods):
            out.append(lane_page(f'page-{pol}-{pod}', f'tab-pod-{pol}-{pod}', pod, route, PORT[pol], PORT[pod], j > 0))
        out.append('  </section>')
    out.append('  </section>')
    return '\n'.join(out)

MED = [('pus', [('ist', 'krpus_trist'), ('sok', 'krpus_egsok'), ('aly', 'krpus_egaly'), ('psd', 'krpus_egpsd')]),
       ('sha', [('dam', 'cnsha_egdam'), ('sok', 'cnsha_egsok'), ('aly', 'cnsha_egaly'), ('psd', 'cnsha_egpsd')])]
PORT.update({'dam': 'Damietta', 'sok': 'Ain Sokhna', 'aly': 'Alexandria', 'psd': 'Port Said'})

def usa_routes():
    return [r for r in USA_IDS if (DATA / f'{r}.json').exists()]

def usa_markup():
    have = set(usa_routes())
    out = ['''
  <section class="lx-group" id="net-usa" data-net="usa" role="tabpanel" aria-labelledby="tab-net-usa" hidden>
  <p class="lx-sub"><span class="lx-updated dash-skeleton" data-draw="last-updated-usa" data-source="route_meta">—</span></p>

  <div class="lx-group">
    <p class="lx-group-label">POL</p>
    <nav class="lx-nav" role="tablist" aria-label="Departure port (USA)">''']
    pols = [(pc, name, [p for p in pods if p[1] in have]) for pc, name, pods in USA]
    pols = [x for x in pols if x[2]]
    for i, (pc, name, _) in enumerate(pols):
        sel = 'true' if i == 0 else 'false'
        out.append(f'      <button class="lx-nav-btn" id="tab-{pc}" role="tab" aria-selected="{sel}" aria-controls="polgroup-{pc}" data-pol="{pc}">{name}</button>')
    out.append('    </nav>\n  </div>')
    for i, (pc, name, pods) in enumerate(pols):
        h = ' hidden' if i else ''
        out.append(f'''
  <section class="lx-group" id="polgroup-{pc}" data-pol="{pc}" role="tabpanel" aria-labelledby="tab-{pc}"{h}>
    <p class="lx-group-label">POD</p>
    <nav class="lx-subnav" role="tablist" aria-label="Destination port (ex {name})">''')
        for j, (pod, _) in enumerate(pods):
            sel = 'true' if j == 0 else 'false'
            out.append(f'      <button class="lx-subnav-btn" id="tab-pod-{pc}-{pod}" role="tab" aria-selected="{sel}" aria-controls="page-{pc}-{pod}" data-pod="{pod}">{USA_POD[pod]}</button>')
        out.append('    </nav>')
        for j, (pod, route) in enumerate(pods):
            a, _, z = route.partition('_')
            out.append(lane_page(f'page-{pc}-{pod}', f'tab-pod-{pc}-{pod}', pod, route, USA_POLNAME[a], 'LA / Long Beach' if route in ('vnsgn_uslgb', 'krpus_uslgb') else USA_PODNAME[z], j > 0))
        out.append('  </section>')
    out.append('  </section>')
    return '\n'.join(out)

def med_routes():
    return [r for _, pods in MED for _, r in pods if (DATA / f'{r}.json').exists()]

def med_markup():
    have = set(med_routes())
    out = ['''
  <section class="lx-group" id="net-med" data-net="med" role="tabpanel" aria-labelledby="tab-net-med" hidden>
  <p class="lx-sub"><span class="lx-updated dash-skeleton" data-draw="last-updated-med" data-source="route_meta">—</span></p>

  <div class="lx-group">
    <p class="lx-group-label">POL</p>
    <nav class="lx-nav" role="tablist" aria-label="Departure port (Mediterranean)">''']
    pols = [(pol, [p for p in pods if p[1] in have]) for pol, pods in MED]
    pols = [(pol, pods) for pol, pods in pols if pods]
    for i, (pol, _) in enumerate(pols):
        sel = 'true' if i == 0 else 'false'
        out.append(f'      <button class="lx-nav-btn" id="tab-med-pol-{pol}" role="tab" aria-selected="{sel}" aria-controls="medpolgroup-{pol}" data-pol="med{pol}">{PORT[pol]}</button>')
    out.append('    </nav>\n  </div>')
    for i, (pol, pods) in enumerate(pols):
        h = ' hidden' if i else ''
        out.append(f'''
  <section class="lx-group" id="medpolgroup-{pol}" data-pol="med{pol}" role="tabpanel" aria-labelledby="tab-med-pol-{pol}"{h}>
    <p class="lx-group-label">POD</p>
    <nav class="lx-subnav" role="tablist" aria-label="Destination port (ex {PORT[pol]})">''')
        for j, (pod, _) in enumerate(pods):
            sel = 'true' if j == 0 else 'false'
            out.append(f'      <button class="lx-subnav-btn" id="tab-med-pod-{pol}-{pod}" role="tab" aria-selected="{sel}" aria-controls="medpage-{pol}-{pod}" data-pod="{pod}">{PORT[pod]}</button>')
        out.append('    </nav>')
        for j, (pod, route) in enumerate(pods):
            out.append(lane_page(f'medpage-{pol}-{pod}', f'tab-med-pod-{pol}-{pod}', pod, route, PORT[pol], PORT[pod], j > 0))
        out.append('  </section>')
    out.append('  </section>')
    return '\n'.join(out)

NI_TAB = '      <button class="lx-subnav-btn" id="tab-ca-pod-ni" role="tab" aria-selected="false" aria-controls="ca-page-ni" data-ca-pod="ni">Corinto (NI)</button>\n'
NI_PAGE = '''
  <section class="lx-page" id="ca-page-ni" data-ca-pod="ni" role="tabpanel" aria-labelledby="tab-ca-pod-ni" hidden>
  <div class="gt">
    <header id="ni-top">
      <p class="gt-title">Corinto (Nicaragua) Schedules — Asia → Corinto</p>
    </header>

    <section class="card" id="ni-sailings">
      <h2>Sailings to Corinto</h2>
      <p class="note">Maersk(MSK) point-to-point 스케줄. POL을 선택하면 해당 출항지만 표시되고, 환적(T/S) 열에서 경유 항구를 한눈에 확인할 수 있습니다.</p>
      <div class="bar" id="ni-pol-chips" role="group" aria-label="Select origin port">
        <button type="button" class="chip" data-ni-pol="" aria-pressed="true">전체</button>
        <button type="button" class="chip" data-ni-pol="Busan" aria-pressed="false">Busan</button>
        <button type="button" class="chip" data-ni-pol="Shanghai" aria-pressed="false">Shanghai</button>
        <button type="button" class="chip" data-ni-pol="Yantian" aria-pressed="false">Yantian</button>
        <button type="button" class="chip" data-ni-pol="Nansha" aria-pressed="false">Nansha</button>
        <button type="button" class="chip" data-ni-pol="Ho Chi Minh" aria-pressed="false">Ho Chi Minh</button>
      </div>
      <div class="scroll">
        <table id="ni-sail-table" class="lx-table" aria-label="Asia to Corinto, Nicaragua sailing schedule">
          <thead><tr>
            <th>POL</th>
            <th>Vessel / Voyage</th>
            <th>ETD</th>
            <th>ETA</th>
            <th>T/T</th>
            <th>환적 (T/S)</th>
          </tr></thead>
          <tbody class="dash-skeleton" data-draw="rows-ni-corinto" data-source="nicaragua_corinto"></tbody>
        </table>
      </div>
      <p class="empty" id="ni-sail-empty" hidden>No sailings to display.</p>
      <div class="lx-mkt-wrap">
        <p class="lx-mkt-title">Market rate<span class="lx-mkt-sub">Shanghai → Corinto · 40ft · USD · CY-CY · LX Pantos rate</span></p>
        <div class="lx-mkt dash-skeleton" data-draw="mkt-cnsha_nicto" data-source="market_rate_40"></div>
      </div>
    </section>
  </div>
  </section>
'''

CC_IDS = ['cnsha_docau', 'cnshk_docau']
CC_NAMES = {'cnsha_docau': ('Shanghai', 'Caucedo'), 'cnshk_docau': ('Shekou', 'Caucedo')}

def cc_page():
    lanes = []
    for i, r in enumerate(['cnshk_docau', 'cnsha_docau']):  # Shenzhen first (user order "심천/상해")
        if not (DATA / f'{r}.json').exists():
            continue
        html = lane_page('x', 'x', 'cc', r, CC_NAMES[r][0], CC_NAMES[r][1], False)
        m = re.search(r'(      <section class="lx-lane".*?\n      </section>\n)', html, re.S)
        code = 'skk' if r == 'cnshk_docau' else 'sha'
        lanes.append(f'    <div class="xpol" id="ccpol-{code}" data-xpol="{code}" role="tabpanel" aria-labelledby="tab-cc-{code}">\n'
                     + m.group(1).replace('40ft · USD · CY-CY · LX Pantos rate', '40ft · USD · CY-DOOR (incl. inland delivery) · LX Pantos rate') + '    </div>\n')
    return '''  <section class="lx-page" id="ca-page-cc" data-ca-pod="cc" role="tabpanel" aria-labelledby="tab-ca-pod-cc" hidden>
    <p class="lx-sub"><span class="lx-updated dash-skeleton" data-draw="last-updated-cc" data-source="route_meta">—</span></p>
    <div class="lx-group">
      <p class="lx-group-label">POL</p>
      <nav class="lx-nav" role="tablist" aria-label="Departure port (Caucedo)">
        <button class="lx-nav-btn" id="tab-cc-all" role="tab" aria-selected="true" data-xpol="all">ALL</button>
        <button class="lx-nav-btn" id="tab-cc-skk" role="tab" aria-selected="false" aria-controls="ccpol-skk" data-xpol="skk">Shenzhen (Shekou)</button>
        <button class="lx-nav-btn" id="tab-cc-sha" role="tab" aria-selected="false" aria-controls="ccpol-sha" data-xpol="sha">Shanghai</button>
      </nav>
    </div>
      <div class="lx-toolbar">
        <label class="lx-toggle">
          <input type="checkbox" class="lx-only-changes">
          <span>Show only new &amp; changed sailings</span>
        </label>
      </div>
''' + ''.join(lanes) + '''  </section>
'''

GT_IDS = ['cnsha_gtpqz', 'cnngb_gtpqz', 'cnshk_gtpqz', 'twkhh_gtpqz']

def gt_lane(route, pol):
    html = lane_page('x', 'x', 'gt', route, pol, 'Puerto Quetzal', False)
    m = re.search(r'(      <section class="lx-lane".*?\n      </section>\n)', html, re.S)
    s = m.group(1)
    s = re.sub(r'\n\s*<div class="lx-badges[^\n]*</div>', '', s)
    s = s.replace('data-source="' + route + '"', 'data-source="sailings port_calls"' if route in ('cnshk_gtpqz', 'twkhh_gtpqz') else 'data-source="sailings"').replace('data-source="port_calls_asia"', 'data-source="port_calls sailings"')
    s = s.replace('<span class="lx-code">' + route.split('_')[0].upper() + ' <i>→</i> GTPQZ</span>', '<span class="lx-code">' + route.split('_')[0].upper() + ' <i>→</i> GTPRQ</span>')
    return s

def gt_page_head():
    return """    <p class="lx-sub"><span class="lx-updated dash-skeleton" data-draw="last-updated-gt" data-source="sailings">—</span></p>
    <div class="lx-group">
      <p class="lx-group-label">POL</p>
      <nav class="lx-nav" role="tablist" aria-label="Departure port (Guatemala)">
        <button class="lx-nav-btn" id="tab-gt-all" role="tab" aria-selected="true" data-xpol="all">ALL</button>
        <button class="lx-nav-btn" id="tab-gt-sha" role="tab" aria-selected="false" aria-controls="gtpol-sha" data-xpol="sha">Shanghai</button>
        <button class="lx-nav-btn" id="tab-gt-ngb" role="tab" aria-selected="false" aria-controls="gtpol-ngb" data-xpol="ngb">Ningbo</button>
        <button class="lx-nav-btn" id="tab-gt-skk" role="tab" aria-selected="false" aria-controls="gtpol-skk" data-xpol="skk">Shenzhen (Shekou)</button>
        <button class="lx-nav-btn" id="tab-gt-khh" role="tab" aria-selected="false" aria-controls="gtpol-khh" data-xpol="khh">Kaohsiung</button>
      </nav>
    </div>
      <div class="lx-toolbar">
        <label class="lx-toggle">
          <input type="checkbox" class="lx-only-changes">
          <span>Show only new &amp; changed sailings</span>
        </label>
      </div>
    <div class="xpol" id="gtpol-sha" data-xpol="sha" role="tabpanel" aria-labelledby="tab-gt-sha">
""" + gt_lane('cnsha_gtpqz', 'Shanghai') + """    </div>
    <div class="xpol" id="gtpol-ngb" data-xpol="ngb" role="tabpanel" aria-labelledby="tab-gt-ngb">
""" + gt_lane('cnngb_gtpqz', 'Ningbo') + """    </div>
    <div class="xpol" id="gtpol-skk" data-xpol="skk" role="tabpanel" aria-labelledby="tab-gt-skk">
""" + gt_lane('cnshk_gtpqz', 'Shenzhen (Shekou)') + """    </div>
    <div class="xpol" id="gtpol-khh" data-xpol="khh" role="tabpanel" aria-labelledby="tab-gt-khh">
""" + gt_lane('twkhh_gtpqz', 'Kaohsiung') + """    </div>
"""

def ca_markup():
    old = rd('ca_section.html')
    # Caucedo: Asia-lane layout (2026-11-10) instead of the old tracker cards
    s = old.index('  <section class="lx-page" id="ca-page-cc"')
    e = old.rindex('  </section>')
    old = old[:s] + cc_page() + old[e:]
    # Guatemala: POL tabs + Asia-style lanes; keep market rate / berthing wait / change history cards below
    gs = old.index('    <header id="gt-top">')
    ge = old.index('    <section class="card" id="gt-freight">')
    old = old[:gs].replace('  <div class="gt">\n', '') + gt_page_head() + '  <div class="gt">\n' + old[ge:]
    anchor = 'data-ca-pod="cc">Caucedo (DO)</button>\n'
    assert anchor in old, 'Caucedo tab anchor missing'
    old = old.replace(anchor, anchor + NI_TAB, 1)
    old = old.rstrip()
    assert old.endswith('</section>')
    return old[: -len('</section>')] + NI_PAGE + '  </section>\n'

# ---------------------------------------------------------------- shim
SHIM = r'''<script>
(function () {
  var cache = {}, calcs = {}, draws = {};
  function data(id) {
    if (Object.prototype.hasOwnProperty.call(cache, id)) return cache[id];
    var S = window.__LX_STATIC__ || {};
    if (Object.prototype.hasOwnProperty.call(S, id)) {
      var rows = S[id] || [];
      cache[id] = { status: 'ok', data: rows, rows: rows, columns: rows[0] ? Object.keys(rows[0]) : [], refreshing: false, meta: [] };
      return cache[id];
    }
    if (calcs[id]) {
      try {
        var r = calcs[id].fn.apply(null, calcs[id].inputs.map(function (i) { return data(i).data || []; }));
        cache[id] = { status: 'ok', data: r, rows: r, columns: r && r[0] ? Object.keys(r[0]) : [], refreshing: false, meta: [] };
      } catch (e) {
        console.error('calc failed', id, e);
        cache[id] = { status: 'error', data: [], message: String(e) };
      }
      return cache[id];
    }
    return { status: 'missing', data: [] };
  }
  function draw(name, fn) {
    if (fn) draws[name] = fn;
    var f = draws[name];
    if (!f) return;
    document.querySelectorAll('[data-draw="' + name + '"]').forEach(function (el) {
      try { f(el); } catch (e) { console.error('draw failed', name, e); }
    });
  }
  var listeners = [];
  function onData(fn) { listeners.push(fn); try { fn(); } catch (e) { console.error(e); } }
  var t;
  window.addEventListener('resize', function () {
    clearTimeout(t);
    t = setTimeout(function () { listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }, 150);
  });
  window.dash = {
    data: data, draw: draw, calc: function (id, spec) { calcs[id] = spec; delete cache[id]; },
    loader: function () {}, onData: onData,
    setLink: function (x) { try { history.replaceState(null, '', '#' + x); } catch (e) {} },
    refresh: function () {}, params: function () { return {}; }, setParams: function () {}, resetParams: function () {},
    colors: ['#2f9e44', '#eab308', '#8a5a2e', '#3b82f6', '#ec4899', '#0891b2', '#7c3aed', '#ea580c']
  };
})();
</script>'''

def lane_nav():
    """Lane picker for the staff page's market-rate entry, in the homepage's own tab order
    (network → POL → POD; C.America is POD → POL like its page). Written to build/data/lane_nav.json,
    read by the staff Worker (GET /api/mkt). Guatemala is one entry (Shanghai → Puerto Quetzal, user 2026-12-19:
    only Shanghai rates are published); it feeds the single Shanghai–Guatemala chart (freight_rate)."""
    def grp(name, items, brk=False):
        g = {'name': name, 'items': [{'name': n, 'routeId': r} for n, r in items]}
        if brk: g['break'] = True
        return g
    row2 = [p for p in POL_ROW2 if any(p == q for q, _ in ASIA)]
    order = [p for p, _ in ASIA if p not in row2] + row2
    pods = dict(ASIA)
    asia = [grp(PORT[p], [(PORT[d], r) for d, r in pods[p]], bool(row2) and p == row2[0]) for p in order]
    usa = [grp(name, [(USA_POD[k], r) for k, r in lanes if (DATA / f'{r}.json').exists()]) for _, name, lanes in USA]
    ca = [grp('Guatemala', [('Shanghai', 'cnsha_gtpqz')]),
          grp('Caucedo (DO)', [(n, r) for n, r in (('Shenzhen (Shekou)', 'cnshk_docau'), ('Shanghai', 'cnsha_docau')) if (DATA / f'{r}.json').exists()]),
          grp('Corinto (NI)', [('Shanghai', 'cnsha_nicto')])]
    med = [grp(PORT[p], [(PORT[d], r) for d, r in lanes]) for p, lanes in MED]
    nets = [('Asia', 'POL', 'POD', asia), ('USA', 'POL', 'POD', usa), ('C.America', 'POD', 'POL', ca), ('Mediterranean', 'POL', 'POD', med)]
    return [{'net': n, 'l1': a, 'l2': b, 'groups': [g for g in gs if g['items']]} for n, a, b, gs in nets]


MBL_CARRIERS = [('KMTC','KMTC (고려해운)'),('SINOKOR','SINOKOR (장금상선)'),('HEUNG-A','HEUNG-A (흥아라인)'),('NAMSUNG','NAMSUNG (남성해운)'),('PANOCEAN','PAN OCEAN (팬오션)'),('DONGJIN','DONGJIN (동진상선)'),('SM LINE','SM LINE (SM상선)'),('HMM','HMM'),('SITC','SITC'),('EMC','EVERGREEN (EMC)'),('WHL','WAN HAI (WHL)'),('YML','YANG MING (YML)'),('GSL','GOLD STAR LINE (GSL)'),('CNC','CNC'),('CMA CGM','CMA CGM'),('MSC','MSC'),('MSK','MAERSK (MSK)'),('ZIM','ZIM'),('HLC','HAPAG-LLOYD (HLC)'),('OOCL','OOCL')]


SB_DATA = ROOT / 'build' / 'data_sb'
SB_NAME = {'txg': 'Xingang', 'pus': 'Busan', 'kan': 'Gwangyang', 'ptk': 'Pyeongtaek', 'inc': 'Incheon', 'sha': 'Shanghai'}
SB_LANES = [('txg', [('pus', 'cntsn_krpus'), ('kan', 'cntsn_krkan'), ('ptk', 'cntsn_krptk')]),
            ('inc', [('txg', 'krinc_cntsn'), ('sha', 'krinc_cnsha')])]

def sb_page(logo):
    """이성범스케쥴 (sungbum.html), linked from the footer: same lane layout as the homepage, direct sailings only.
    Its rows live in build/data_sb, not build/data, because the data sync mirrors build/data from the dashboard and
    commits only build/data and index.html. For the same reason nothing here may depend on the build time."""
    data = {p.stem: json.loads(p.read_text(encoding='utf-8')) for p in sorted(SB_DATA.glob('*.json'))}
    data_js = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    ids = [r for _, pods in SB_LANES for _, r in pods]
    upd = data['route_meta'][0]['updateDate']
    tabs, groups = [], []
    for i, (pol, pods) in enumerate(SB_LANES):
        tabs.append(f'<button class="lx-nav-btn" id="tab-pol-{pol}" role="tab" aria-selected="{"false" if i else "true"}" aria-controls="polgroup-{pol}" data-pol="{pol}">{SB_NAME[pol]}</button>')
        sub = ''.join(f'<button class="lx-subnav-btn" id="tab-pod-{pol}-{pod}" role="tab" aria-selected="{"false" if j else "true"}" aria-controls="page-{pol}-{pod}" data-pod="{pod}">{SB_NAME[pod]}</button>' for j, (pod, _) in enumerate(pods))
        lanes = ''.join(lane_page(f'page-{pol}-{pod}', f'tab-pod-{pol}-{pod}', pod, r, SB_NAME[pol], SB_NAME[pod], j > 0) for j, (pod, r) in enumerate(pods))
        # no port-call / market-rate / berthing data for these lanes
        lanes = '\n'.join(l for l in lanes.split('\n') if 'lx-pc-wrap' not in l and 'lx-mkt-wrap' not in l)
        groups.append(f'''
  <section class="lx-group" id="polgroup-{pol}" data-pol="{pol}" role="tabpanel" aria-labelledby="tab-pol-{pol}"{" hidden" if i else ""}>
    <p class="lx-group-label">POD</p>
    <nav class="lx-subnav" role="tablist" aria-label="Destination port (ex {SB_NAME[pol]})">{sub}</nav>{lanes}
  </section>''')
    js = rd('main.html').replace('__ROUTE_IDS__', json.dumps(ids))
    for old, new in (("'KMTC': 'https", "'PANCON': 'https://www.pancon.co.kr/pan/pageLink.pcl?link=index&nationals=KR',\n    'KMTC': 'https"),
                     ("MSK: '#0f5fa8'", "MSK: '#0f5fa8', PANCON: '#15803d'"),
                     ("'lx-cf-on-v1'", "'lx-sb-cf-on-v1'"),
                     ("'lx-stage-filter-v1'", "'lx-sb-stage-filter-v1'"),
                     ("'Shanghai': 'CN(SHANGHAI)'", "'Xingang': 'CN(XINGANG)', 'Gwangyang': 'KR(GWANGYANG)', 'Pyeongtaek': 'KR(PYEONGTAEK)', 'Shanghai': 'CN(SHANGHAI)'"),
                     ('LX_Pantos_Asia_Schedule_', 'LX_Pantos_Sinotrans_Schedule_')):
        assert js.count(old) == 1, old
        js = js.replace(old, new)
    page = f'''<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>이성범스케쥴 | LX Pantos × SINOTRANS</title>
<link rel="icon" href="{logo}">
{rd('base.css')}
{rd('page.css')}
{rd('extra.css')}
{rd('theme.css')}
{rd('sungbum.css')}
</head>
<body>
<div class="lx-page-wrap">
<header class="lx-topbar">
  <div class="lx-topbar-in">
    <a class="lx-brand" href="./"><img src="{logo}" alt="LX Pantos"><span class="sb-x" aria-hidden="true">×</span><span class="sb-sino">SINOTRANS</span></a>
    <button type="button" class="lx-dl-link" id="lx-download-xlsx" title="전체 스케쥴 엑셀 다운로드">다운로드</button>
  </div>
</header>
<section class="lx-hero sb-hero">
  <div class="lx-hero-in">
    <div class="sb-hero-txt">
      <p class="sb-duo"><span class="sb-duo-lx">LX PANTOS</span><span class="sb-duo-x" aria-label="and">×</span><span class="sb-duo-sino">SINOTRANS</span></p>
      <h1>이성범 <span class="thin">스케쥴</span></h1>
      <p class="lx-hero-sub">신강 · 인천 출발 한국–중국 직항 스케줄</p>
      <span class="lx-updated-pill">Update {upd}</span>
    </div>
    {rd('sungbum_ship.svg')}
  </div>
</section>
<div class="lx-dash">
  <section class="lx-group" id="net-asia" data-net="asia">
  <div class="lx-group">
    <button type="button" class="lx-btn lx-btn-sm" id="lx-copy-all-asia" style="align-self: flex-start;">Copy all</button>
  </div>
  <div class="lx-infostrip">
  <div class="lx-group" id="lx-holidays-group">
    <p class="lx-group-label">🗓️ Upcoming holidays · 45일 이내 (KR · CN)</p>
    <div class="lx-holidays" id="lx-holidays" data-draw="holidays-banner" data-source="holidays" aria-label="Upcoming holidays"></div>
  </div>
  </div>
  <div class="lx-group">
    <p class="lx-group-label">POL</p>
    <nav class="lx-nav" role="tablist" aria-label="Departure port">{''.join(tabs)}</nav>
  </div>{''.join(groups)}
  </section>
</div>
<footer class="lx-footer">
  <div class="lx-footer-in">
    <div><img src="{logo}" alt="LX Pantos"><span class="sb-foot-sino">× SINOTRANS</span><p>선사 공개 스케줄 기준이며 변경될 수 있습니다. 부킹 전 선사에 확인해 주세요.</p></div>
  </div>
</footer>
</div>
<script>window.__LX_STATIC__ = {data_js};</script>
{SHIM}
{js}
</body>
</html>
'''
    (ROOT / 'sungbum.html').write_text(page, encoding='utf-8')


def main():
    import tt_stats
    TT.update(tt_stats.stats(tt_stats.update()))
    data = {}
    for p in sorted(DATA.glob('*.json')):
        if p.stem in ('tt_history', 'lane_nav'):  # build-time / staff page only, not shipped to the page
            continue
        v = json.loads(p.read_text(encoding='utf-8'))
        if isinstance(v, dict):
            for k in ('rows', 'data', 'results'):
                if isinstance(v.get(k), list):
                    v = v[k]; break
        data[p.stem] = v
    data_js = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')

    merge_new_lanes()
    (DATA / 'lane_nav.json').write_text(json.dumps(lane_nav(), ensure_ascii=False, indent=1), encoding='utf-8')
    route_ids = [r for _, pods in ASIA for _, r in pods] + usa_routes() + med_routes() + [r for r in CC_IDS if (DATA / f'{r}.json').exists()] + GT_IDS
    gt = rd('gt.html')
    marker = '  // ---- POL/POD port flags ----'
    assert marker in gt
    gt = gt.replace(marker, rd('nicaragua.js') + marker, 1)
    if "'Corinto (NI)'" not in gt:
        gt = gt.replace("'Caucedo (DO)': '🇩🇴',", "'Caucedo (DO)': '🇩🇴',\n      'Corinto (NI)': '🇳🇮',", 1)

    built = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime('%Y-%m-%d %H:%M KST')
    now_kst = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))
    built_short = now_kst.strftime('%m/%d %H:%M')
    logo = rd('logo.txt').strip()
    mbl_carrier_options = ''.join(f'<option value="{k}">{v}</option>' for k, v in MBL_CARRIERS)

    page = f'''<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LX Pantos Textile / Garment Schedule</title>
<meta name="description" content="LX Pantos Textile / Garment 선적 스케줄 (Asia · USA · C.America · Mediterranean)">
<link rel="icon" href="{logo}">
{rd('base.css')}
{rd('page.css')}
{rd('extra.css')}
{rd('theme.css')}
</head>
<body>
<div class="lx-page-wrap">
<header class="lx-topbar">
  <div class="lx-topbar-in">
    <a class="lx-brand" href="./"><img src="{logo}" alt="LX Pantos"><span class="lx-brand-div"></span><span class="lx-brand-name">Textile / Garment Schedule</span></a>
    <button type="button" class="lx-dl-link" id="lx-download-xlsx" aria-label="아시아 전체 스케쥴 엑셀 다운로드" title="아시아 전체 스케쥴 엑셀 다운로드">다운로드</button>
    <span class="lx-tb-break" aria-hidden="true"></span>
    <button type="button" class="lx-mbl-toggle" id="lx-mbl-toggle" aria-expanded="false" aria-controls="mbl-track"><span class="lx-mbl-dot" aria-hidden="true"></span>MBL<span class="lx-mbl-long"> 도착</span> 추적</button>
    <button type="button" class="lx-mbl-toggle lx-vsl-toggle" id="lx-vsl-toggle" aria-expanded="false" aria-controls="vsl-track"><span class="lx-mbl-dot" aria-hidden="true"></span>모선 추적</button>
    <a class="lx-tool-link" href="https://www.tradlinx.com/ko/container-terminal-schedule" target="_blank" rel="noopener" title="한국 컨테이너 터미널 선석 스케줄 조회 (트레드링스)" aria-label="한국 터미널 조회 (새 창)"><svg class="lx-tool-ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5h12"/><path d="M4 9h16"/><path d="M14 9v4"/><rect x="11.5" y="13" width="5" height="3.5" rx=".5"/><path d="M2 21h20"/><path d="M8 5 4 9"/></svg><span class="lx-tool-txt">한국 터미널 조회</span></a>
    <a class="lx-tool-link" href="https://www.forwarder.kr/tariff/" target="_blank" rel="noopener" title="2026년 화물자동차 안전운임(컨테이너) 요율 확인" aria-label="한국 안전운임제 확인 (새 창)"><svg class="lx-tool-ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 6.5h12v10h-12z"/><path d="M13.5 10h4l3 3.2v3.3h-7"/><circle cx="6" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/><path d="m5 11.3 1.8 1.8 3.4-3.6"/></svg><span class="lx-tool-txt">한국 안전운임제 확인</span></a>
    <a class="lx-staff-link" href="https://vessel-alert.pages.dev/" target="_blank" rel="noopener" title="LX Pantos staff only">Staff login</a>
    <div class="lx-mbl-pop" id="mbl-track" role="dialog" aria-label="MBL 도착 추적 메일" hidden>
      <div class="lx-mbl-head">
        <h3>MBL 도착 추적 메일</h3>
        <button type="button" class="lx-mbl-close" aria-label="닫기">×</button>
      </div>
      <p class="lx-mbl-lead">MBL 번호·선사를 넣으면 매일 오전 선사 화물추적 결과를 메일로 보내 드리고, POD 도착이 확인되면 자동으로 끝납니다.</p>
      <form id="lx-mbl-form" class="lx-mbl-form" novalidate>
        <label><span>MBL No.</span><input name="mbl" required maxlength="30" autocomplete="off" spellcheck="false" placeholder="예) MEDU1234567"></label>
        <label><span>선사 Carrier</span><select name="carrier" required>
          <option value="">선택하세요</option>
          {mbl_carrier_options}
        </select></label>
        <label class="lx-mbl-wide"><span>HBL No. <em>선택 · 여러 개는 쉼표로 구분 · 메일에 함께 표기</em></span><input name="hbl" maxlength="200" autocomplete="off" spellcheck="false" placeholder="예) LXHCM2611001"></label>
        <label class="lx-mbl-wide"><span>메일 E-mail</span><input name="email" type="email" required maxlength="80" autocomplete="email" placeholder="name@lxpantos.com"></label>
        <div class="lx-mbl-wide lx-mbl-ccwrap"><label for="lx-cc-input"><span>참조 CC <em>선택 · Enter로 추가 · 이 브라우저에 저장</em></span></label>
          <div class="lx-cc-box" id="lx-cc-box"><input id="lx-cc-input" autocomplete="off" spellcheck="false" inputmode="email"></div></div>
        <div class="lx-mbl-wide lx-mbl-thread"><span class="lx-mbl-tlabel">메일 스레드 <em>선택 · Outlook 메일(.msg/.eml)을 올리면 매일 보고가 그 메일의 회신(RE:)으로 이어집니다</em></span>
          <input type="file" id="lx-mbl-file" accept=".msg,.eml,message/rfc822,application/vnd.ms-outlook" hidden>
          <button type="button" class="lx-mbl-drop" id="lx-mbl-drop">메일 파일을 여기로 끌어 놓거나 눌러서 선택<small>Outlook(Windows): 메일을 바탕화면으로 끌어 저장 → .msg · Mac/새 Outlook/웹: 다운로드 → .eml</small></button>
          <div class="lx-mbl-tinfo" id="lx-mbl-tinfo" hidden></div></div>
        <label><span>PO No. <em>선택</em></span><input name="po" maxlength="200" autocomplete="off" spellcheck="false" placeholder="예) PO12345, PO12346"></label>
        <label><span>Fashion No. <em>선택</em></span><input name="fashion" maxlength="200" autocomplete="off" spellcheck="false" placeholder="예) FS-2611-001"></label>
        <label class="lx-mbl-wide"><span>비고 Remark <em>선택 · 메일에 함께 표기</em></span><input name="memo" maxlength="300" autocomplete="off" placeholder="예) 바이어명, 스타일, 수량 등"></label>
        <button type="submit" class="lx-mbl-submit lx-mbl-wide">추적 시작</button>
      </form>
      <p class="lx-mbl-msg" id="lx-mbl-msg" role="status" aria-live="polite"></p>
      <details class="lx-mbl-stop" id="lx-mbl-stopbox">
        <summary>추적 중단 요청</summary>
        <p class="lx-mbl-lead">등록한 메일로 요청하면 추적이 끝나고(CC 포함 전원), CC로 받는 분이 요청하면 그 주소만 CC에서 빠집니다. 보내 드리는 확인 메일의 버튼을 눌러야 적용됩니다.</p>
        <form id="lx-mbl-stop" class="lx-mbl-form" novalidate>
          <label><span>MBL No.</span><input name="mbl" required maxlength="30" autocomplete="off" spellcheck="false" placeholder="예) MEDU1234567"></label>
          <label><span>내 메일 E-mail</span><input name="email" type="email" required maxlength="80" autocomplete="email" placeholder="name@lxpantos.com"></label>
          <button type="submit" class="lx-mbl-submit lx-mbl-stopbtn lx-mbl-wide">확인 메일 받기</button>
        </form>
        <p class="lx-mbl-msg" id="lx-mbl-stopmsg" role="status" aria-live="polite"></p>
      </details>
    </div>
    <div class="lx-mbl-pop lx-vsl-pop" id="vsl-track" role="dialog" aria-label="모선 추적 메일" hidden>
      <div class="lx-mbl-head">
        <h3>모선 추적 메일</h3>
        <button type="button" class="lx-mbl-close" aria-label="닫기">×</button>
      </div>
      <p class="lx-mbl-lead">모선·도착항을 넣으면 매일 오전 선사 홈페이지의 모선 스케줄(기항지별 도착·출항)을 메일로 보내 드리고, 도착항 입항이 확인되면 자동으로 끝납니다. LX Pantos 메일(@lxpantos.com)만 가능합니다.</p>
      <form id="lx-vsl-form" class="lx-mbl-form" novalidate>
        <label><span>모선명 Vessel</span><input name="vessel" required maxlength="40" autocomplete="off" spellcheck="false" placeholder="예) SITC DALIAN"></label>
        <label><span>항차 Voyage <em>선택</em></span><input name="voyage" maxlength="20" autocomplete="off" spellcheck="false" placeholder="예) 2639N"></label>
        <label><span>선사 Carrier</span><select name="carrier" required>
          <option value="">선택하세요</option>
          {mbl_carrier_options}
        </select></label>
        <label><span>도착항 Destination</span><input name="port" required maxlength="60" autocomplete="off" placeholder="예) Shanghai"></label>
        <label class="lx-mbl-wide"><span>메일 E-mail</span><input name="email" type="email" required maxlength="80" autocomplete="email" placeholder="name@lxpantos.com"></label>
        <label class="lx-mbl-wide"><span>참조 CC <em>선택 · 쉼표로 구분 · 최대 5명 · @lxpantos.com</em></span><input name="cc" maxlength="300" autocomplete="off" spellcheck="false" placeholder="name2@lxpantos.com, name3@lxpantos.com"></label>
        <div class="lx-mbl-wide lx-mbl-thread"><span class="lx-mbl-tlabel">메일 스레드 <em>선택 · Outlook 메일(.msg/.eml)을 올리면 매일 보고가 그 메일의 회신(RE:)으로 이어집니다</em></span>
          <input type="file" id="lx-vsl-file" accept=".msg,.eml,message/rfc822,application/vnd.ms-outlook" hidden>
          <button type="button" class="lx-mbl-drop" id="lx-vsl-drop">메일 파일을 여기로 끌어 놓거나 눌러서 선택<small>Outlook(Windows): 메일을 바탕화면으로 끌어 저장 → .msg · Mac/새 Outlook/웹: 다운로드 → .eml</small></button>
          <div class="lx-mbl-tinfo" id="lx-vsl-tinfo" hidden></div></div>
        <label class="lx-mbl-wide"><span>비고 Remark <em>선택 · 메일에 함께 표기</em></span><input name="memo" maxlength="300" autocomplete="off" placeholder="예) 바이어명, 관련 MBL 등"></label>
        <button type="submit" class="lx-mbl-submit lx-mbl-wide">추적 시작</button>
      </form>
      <p class="lx-mbl-msg" id="lx-vsl-msg" role="status" aria-live="polite"></p>
      <details class="lx-mbl-stop">
        <summary>추적 중단 요청</summary>
        <p class="lx-mbl-lead">등록한 메일로 요청하면 추적이 끝나고(CC 포함 전원), CC로 받는 분이 요청하면 그 주소만 CC에서 빠집니다. 보내 드리는 확인 메일의 버튼을 눌러야 적용됩니다.</p>
        <form id="lx-vsl-stop" class="lx-mbl-form" novalidate>
          <label><span>모선명 Vessel</span><input name="vessel" required maxlength="40" autocomplete="off" spellcheck="false" placeholder="예) SITC DALIAN"></label>
          <label><span>내 메일 E-mail</span><input name="email" type="email" required maxlength="80" autocomplete="email" placeholder="name@lxpantos.com"></label>
          <button type="submit" class="lx-mbl-submit lx-mbl-stopbtn lx-mbl-wide">확인 메일 받기</button>
        </form>
        <p class="lx-mbl-msg" id="lx-vsl-stopmsg" role="status" aria-live="polite"></p>
      </details>
    </div>
  </div>
</header>
<section class="lx-hero">
  <svg class="lx-hero-routes" viewBox="0 0 720 320" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    <defs><linearGradient id="lxArc" x1="0" x2="1"><stop offset="0" stop-color="#ff3d6e" stop-opacity="0"/><stop offset=".45" stop-color="#ff3d6e" stop-opacity=".9"/><stop offset="1" stop-color="#ffb3c6" stop-opacity=".5"/></linearGradient></defs>
    <path d="M120 250 C 260 90, 470 70, 640 150"/>
    <path d="M180 270 C 300 170, 420 160, 560 230"/>
    <path d="M90 200 C 230 40, 520 20, 700 90"/>
    <path d="M240 290 C 360 220, 500 220, 620 280"/>
    <g><circle cx="120" cy="250" r="3.5"/><circle class="halo" cx="120" cy="250" r="5"/></g>
    <g><circle cx="640" cy="150" r="3.5"/><circle class="halo" cx="640" cy="150" r="5" style="animation-delay:.9s"/></g>
    <g><circle cx="560" cy="230" r="3"/><circle class="halo" cx="560" cy="230" r="4.5" style="animation-delay:1.6s"/></g>
    <g><circle cx="700" cy="90" r="3"/></g><g><circle cx="180" cy="270" r="2.6"/></g><g><circle cx="620" cy="280" r="2.6"/></g>
  </svg>
  <div class="lx-hero-in">
    <p class="lx-hero-eyebrow">Asia · USA · Central America · Mediterranean</p>
    <h1>LX Pantos <span class="thin">Textile &amp; Garment Schedule</span></h1>
    <p class="lx-hero-sub">주요 노선의 직항 선박 스케줄을 선사별로 모아 평일 매일 업데이트합니다.</p>
    <span class="lx-updated-pill" id="hero-updated" data-built="{built_short}">—</span>
  </div>
</section>
<div class="lx-dash">
  <div class="lx-group lx-netgroup">
    <p class="lx-group-label">Network</p>
    <nav class="lx-nav" role="tablist" aria-label="Network">
      <button class="lx-nav-btn" id="tab-net-asia" role="tab" aria-selected="true" aria-controls="net-asia" data-net="asia">Asia</button>
      <button class="lx-nav-btn" id="tab-net-usa" role="tab" aria-selected="false" aria-controls="net-usa" data-net="usa">USA</button>
      <button class="lx-nav-btn" id="tab-net-ca" role="tab" aria-selected="false" aria-controls="net-ca" data-net="ca">C.America</button>
      <button class="lx-nav-btn" id="tab-net-med" role="tab" aria-selected="false" aria-controls="net-med" data-net="med">Mediterranean</button>
    </nav>
  </div>
  <header class="lx-head">
    <p class="lx-sub" id="lx-updated-row"><span class="lx-updated dash-skeleton" data-draw="last-updated" data-source="route_meta">—</span></p>
  </header>
{asia_markup()}
{usa_markup()}
{ca_markup()}
{med_markup()}
</div>
<footer class="lx-footer">
  <div class="lx-footer-in">
    <div><img src="{logo}" alt="LX Pantos"><p>Textile / Garment Schedule <a class="lx-foot-sb" href="./sungbum.html">이성범스케쥴</a></p><p>사이트 생성 {built}</p></div>
  </div>
</footer>
</div>
{rd('d3.html')}
<script>window.__LX_STATIC__ = {data_js};</script>
{SHIM}
{rd('main.html').replace('__ROUTE_IDS__', json.dumps(route_ids))}
{rd('calcs.html')}
{gt}
{rd('pc.html')}
{rd('mkt.html')}
{rd('summary.html')}
<script>
{rd('mailfile.js')}
</script>
{rd('mbl.html')}
{rd('vsl.html')}
{rd('xmas.html')}
</body>
</html>
'''
    (ROOT / 'index.html').write_text(page, encoding='utf-8')
    sb_page(logo)
    print('wrote index.html', len(page), 'bytes;', len(data), 'datasets')

if __name__ == '__main__':
    main()
