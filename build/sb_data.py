import json,datetime as D,re
T=D.date(2026,12,31); END=D.date(2027,2,28)
raw={r:[] for r in ('cntsn_krpus','cntsn_krkan','cntsn_krptk','krinc_cntsn','krinc_cnsha')}
def add(lane,c,txt):
    for l in txt.strip().splitlines():
        v,y,a,b,s=l.split('|'); f=lambda x:D.date(2026 if x[0]=='1' and len(x)==4 and x[:2]=='12' else 2027,int(x[:2]),int(x[2:]))
        raw[lane].append((c,v,y,f(a),f(b),s))
PG=[('2647E','0101','0103','0104'),('2701E','0107','0110','0111'),('2702E','0114','0117','0118'),('2703E','0121','0123','0125'),('2704E','0128','0130','0201'),('2705E','0204','0206','0208'),('2706E','0211','0213','0215'),('2707E','0218','0220','0222'),('2708E','0225','0227',None)]
add('cntsn_krpus','KMTC','\n'.join(f'PEGASUS GRACE|{v}|{a}|{b}|CNS1' for v,a,b,_ in PG)+'''
SUNNY CANNA|2616E|0104|0108|NCJ
STAR CLIPPER|2701E|0106|0109|NCJ
SKY FLOWER|2624E|0107|0111|CKJ
SUNNY CLOVER|2624E|0108|0111|CKJ
ONE PRESENCE|701W|0113|0115|NWX
SUNNY CAMELLIA|2701E|0113|0116|NCJ
X-PRESS CASSIOPEIA|26050E|0118|0120|NWX
SKY FLOWER|2701E|0120|0124|CKJ
SUNNY CLOVER|2701E|0121|0125|CKJ
SUNNY CANNA|2701E|0124|0127|NCJ
STAR CLIPPER|2702E|0125|0128|NCJ
SUNNY CAMELLIA|2702E|0201|0204|NCJ
JPO LIBRA|653E|0203|0205|NWX
SKY FLOWER|2702E|0203|0206|CKJ
SUNNY CLOVER|2702E|0204|0208|CKJ
SUNNY CANNA|2702E|0212|0216|NCJ
STAR CLIPPER|2703E|0212|0216|NCJ
SKY FLOWER|2703E|0216|0220|CKJ
X-PRESS CARINA|27003E|0217|0219|NWX
SUNNY CLOVER|2703E|0218|0222|CKJ
SUNNY CAMELLIA|2703E|0221|0224|NCJ''')
add('cntsn_krkan','KMTC','\n'.join(f'PEGASUS GRACE|{v}|{a}|{k}|CNS1' for v,a,b,k in PG if k))
NP='''2647E|0101|0103|0104
2701E|0108|0110|0111
2702E|0115|0117|0118
2703E|0121|0123|0125
2704E|0128|0130|0201
2705E|0204|0206|0208
2706E|0211|0213|0215
2707E|0218|0220|0222
2708E|0225|0227|0301'''.split('\n')
add('cntsn_krpus','NAMSUNG','\n'.join('PEGASUS GRACE|{}|{}|{}|BXQ'.format(*x.split('|')[:3]) for x in NP)+'''
SUNNY CANNA|2616E|0104|0108|NCJ
STAR CLIPPER|2701E|0106|0109|NCJ
SUNNY CAMELLIA|2701E|0113|0117|NCJ
STAR CLIPPER|2702E|0124|0127|NCJ
SUNNY CANNA|2701E|0124|0128|NCJ
SUNNY CAMELLIA|2702E|0203|0207|NCJ
STAR CLIPPER|2703E|0214|0217|NCJ
SUNNY CANNA|2702E|0214|0218|NCJ
SUNNY CAMELLIA|2703E|0224|0228|NCJ''')
add('cntsn_krkan','NAMSUNG','\n'.join('PEGASUS GRACE|{0}|{1}|{3}|BXQ'.format(*x.split('|')) for x in NP)+'''
SUNNY CANNA|2616E|0104|0121|NCJ
STAR CLIPPER|2701E|0106|0122|NCJ
SUNNY CAMELLIA|2701E|0113|0131|NCJ
STAR CLIPPER|2702E|0124|0210|NCJ
SUNNY CANNA|2701E|0124|0211|NCJ
SUNNY CAMELLIA|2702E|0203|0221|NCJ
STAR CLIPPER|2703E|0214|0303|NCJ
SUNNY CANNA|2702E|0214|0304|NCJ
SUNNY CAMELLIA|2703E|0224|0314|NCJ''')
SK='''SIRIUS|2636E|0104|0106|0108|KXS1
RIGEL|2617E|0104|0107|0109|BSS1
SIRIUS|2701E|0111|0113|0114|KXS1
RIGEL|2701E|0112|0115|0117|BSS1
SIRIUS|2702E|0117|0120|0121|KXS1
RIGEL|2702E|0120|0123|0124|BSS1
SIRIUS|2703E|0124|0127|0128|KXS1
RIGEL|2703E|0127|0130|0131|BSS1
SIRIUS|2704E|0131|0202|0204|KXS1
RIGEL|2704E|0203|0206|0207|BSS1
SIRIUS|2705E|0207|0209|0211|KXS1
RIGEL|2705E|0210|0213|0214|BSS1
SIRIUS|2706E|0214|0216|0218|KXS1
RIGEL|2706E|0217|0220|0221|BSS1
SIRIUS|2707E|0221|0223|0225|KXS1
RIGEL|2707E|0224|0227|0228|BSS1
SIRIUS|2708E|0228|0302|0304|KXS1'''.split('\n')
for x in SK:
    v,y,a,b,k,s=x.split('|'); add('cntsn_krpus','SINOKOR',f'SAWASDEE {v}|{y}|{a}|{b}|{s}'); add('cntsn_krkan','SINOKOR',f'SAWASDEE {v}|{y}|{a}|{k}|{s}')
add('cntsn_krpus','MSK','''SYNERGY BUSAN|652E|0101|0104|Asia Shuttle 14
SEASPAN LINGUE|653E|0109|0112|Asia Shuttle 14
UTE|701E|0112|0115|Asia Shuttle 14
REN JIAN 25|703S|0122|0125|Asia Shuttle 4
UTE|704S|0129|0201|Asia Shuttle 4
REN JIAN 25|705S|0205|0208|Asia Shuttle 4
UTE|706S|0212|0215|Asia Shuttle 4
REN JIAN 25|707S|0219|0222|Asia Shuttle 4
UTE|708S|0226|0301|Asia Shuttle 4''')
add('cntsn_krptk','SINOKOR','\n'.join(f'NAGOYA TRADER|{x}|PXS' for x in '2673E|0103|0105 2674E|0108|0109 2701E|0112|0113 2702E|0116|0117 2703E|0120|0121 2704E|0124|0126 2705E|0128|0127 2706E|0130|0201 2707E|0203|0205 2708E|0208|0209 2709E|0211|0213 2710E|0215|0216 2711E|0216|0216 2712E|0219|0220 2713E|0223|0223 2714E|0226|0227'.split()))
add('krinc_cntsn','PANCON','XIN HE DA|2785W|1231|0102|CI4\n'+'\n'.join(f'XIN HE DA|{x}|CI4' for x in '2787W|0106|0108 2788W|0111|0113 2789W|0117|0119 2790W|0124|0126 2791W|0131|0202 2792W|0207|0209 2793W|0214|0216 2794W|0221|0223 2795W|0228|0302'.split()))
V={'T':'PEGASUS TERA','X':'XIN MING ZHOU 20','G':'PANCON GLORY'}
S='T2628W|0103|0106 X2702W|0103|0104 G2639W|0105|0108 X2703W|0107|0110 T2701W|0109|0113 G2640W|0111|0113 X2704W|0113|0116 G2641W|0115|0117 T2702W|0116|0119 X2705W|0118|0121 G2701W|0120|0124 T2703W|0123|0126 X2706W|0124|0127 G2702W|0127|0131 T2704W|0130|0202 X2707W|0131|0203 G2703W|0203|0207 T2705W|0206|0209 X2708W|0207|0210 G2704W|0210|0214 T2706W|0213|0216 X2709W|0214|0217 G2705W|0217|0221 T2707W|0220|0223 X2710W|0221|0224 G2706W|0224|0228 T2708W|0227|0302 X2711W|0228|0303'
add('krinc_cnsha','PANCON','\n'.join(f'{V[x[0]]}|{x[1:]}|CI2' for x in S.split()))
PO='T2628W|0103|0106 G2639W|0105|0109 T2701W|0109|0112 G2640W|0112|0116 T2702W|0116|0120 G2701W|0119|0123 T2703W|0123|0127 G2702W|0126|0130 T2704W|0130|0203 G2703W|0202|0206 T2705W|0206|0210 G2704W|0208|0212 T2706W|0213|0217 G2705W|0215|0219 T2707W|0220|0224 G2706W|0222|0226 T2708W|0227|0303'
add('krinc_cnsha','PANOCEAN','\n'.join(f'{V[x[0]]}|{x[1:]}|{"IS1" if x[0]=="T" else "INS"}' for x in PO.split()))
CLOSED={('PANOCEAN','PEGASUS TERA',v) for v in('2628W','2701W','2702W')}|{('PANOCEAN','PANCON GLORY','2639W'),('PANCON','XIN HE DA','2785W'),('PANCON','XIN MING ZHOU 20','2702W')}
CLOSED|={('KMTC',a,b) for a,b in [('PEGASUS GRACE','2647E'),('PEGASUS GRACE','2701E'),('PEGASUS GRACE','2702E'),('SUNNY CANNA','2616E'),('STAR CLIPPER','2701E'),('ONE PRESENCE','701W'),('SUNNY CAMELLIA','2701E'),('SKY FLOWER','2701E'),('SUNNY CLOVER','2701E')]}
f=lambda d:d.strftime('%m-%d (%a)')
NM={'cntsn':'Xingang','krinc':'Incheon','krpus':'Busan','krkan':'Gwangyang','krptk':'Pyeongtaek','cnsha':'Shanghai'}
meta=[]
for lane,rows in raw.items():
    ex=0; m={}
    for c,v,y,a,b,s in rows:
        assert T<=a<=END,(v,y,a)
        tt=(b-a).days
        if tt<1 or tt>10: ex+=1; print('excluded',lane,c,v,y,a,b); continue
        m.setdefault((v,y,a,b),[]).append((c,s))
    out=[]
    for (v,y,a,b),cs in sorted(m.items(),key=lambda k:(k[0][2],k[0][3],k[0][0])):
        names=' / '.join(sorted({c for c,_ in cs}))
        cl=[c for c in names.split(' / ') if (c,v,y) in CLOSED]
        out.append(dict(closedCarriers=' / '.join(cl) or None,bookingClosed=bool(cl) and len(cl)==len(names.split(' / ')),carrier=names,vessel=v,voyage=y,service=cs[0][1],etd=f(a),eta=f(b),tt=(b-a).days,prevEtd=f(a),prevEta=f(b),prevTt=(b-a).days,status='unchanged',changedFields=[],altDates=None))
    json.dump(out,open(f'build/data_sb/{lane}.json','w'),ensure_ascii=False,indent=1)
    p,q=lane.split('_'); from collections import Counter
    meta.append(dict(routeId=lane,label=f'{NM[p]} → {NM[q]}',pol=NM[p],pod=NM[q],group='sb',updateDate='12/31',newCount=0,changedCount=0,excludedCount=ex,vesselCount=len(out)))
    print(lane,len(out),dict(Counter(r['carrier'] for r in out)))
json.dump(meta,open('build/data_sb/route_meta.json','w'),ensure_ascii=False,indent=1)
json.dump([h for h in json.load(open('build/data/holidays.json')) if h['code'] in('KR','CN')],open('build/data_sb/holidays.json','w'),ensure_ascii=False,indent=1)
