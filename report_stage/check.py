"""Exercise the running local report service with synthetic fixtures only."""
from datetime import datetime
from io import BytesIO
from pathlib import Path
from zoneinfo import ZoneInfo
import json
import base64

import httpx
from openpyxl import load_workbook
from pypdf import PdfReader
from .server import HOST, STATE

day=str(datetime.now(ZoneInfo("Asia/Kolkata")).date())
client=httpx.Client(base_url='http://'+HOST,trust_env=False,timeout=30)
assert "STAGING • TEST DATA ONLY" in client.get('/').text
sessions=[]
def login(name):
    access=json.loads((STATE/'access.json').read_text())
    data=client.post('/api/auth/login',json=dict(username=name,password=access[name])).json()
    shops={o['code']:o['id'] for o in data['user']['outlets']}
    h={'X-Auth-Token':data['token'],'X-Outlet-Id':shops['MAIN']}
    sessions.append(h)
    return h,shops


def call(path,headers,body=None,**params):
    r=client.request('POST' if body else 'GET','/api/'+path,headers=headers,json=body,params=params)
    assert r.is_success,(path,r.status_code)
    return r.json() if 'json' in r.headers['content-type'] else r.content


try:
    owner,shops=login('demoowner')
    staff,_=login('demostaff')
    def report(kind,fmt='json',headers=owner,**params):
        return call('reports/export',headers,report_type=kind,file_format=fmt,**params)
    for kind in ('ledger','transactions','summary','outstanding','inventory'):
        params={'date':day} if kind=='inventory' else {'start_date':day,'end_date':day}
        if kind in ('ledger','transactions'):
            params['party']='Test Raj'
            for name in ('T','Test Ra','Other Customer'):
                assert 'error' in report(kind,party=name)
            assert report(kind,headers=staff,**params)['recipient']=='Test Raj'
            assert 'error' in report(kind,headers={**owner,'X-Outlet-Id':'ALL'},**params)
        else:
            assert 'error' in report(kind,headers=staff,**params)
        preview=report(kind,**params)
        assert 'revision' in preview,preview.get('error')
        assert 'error' in report(kind,'pdf',revision='changed',**params)
        params['revision']=preview['revision']
        pdf=PdfReader(BytesIO(report(kind,'pdf',**params)))
        sheet=load_workbook(BytesIO(report(kind,'excel',**params))).active
        pages=report(kind,'images',**params)['pages']
        assert len(pages)==len(pdf.pages) and sheet.max_row>len(preview['rows'])
        assert all(base64.b64decode(p).startswith(b'\x89PNG') for p in pages)
        if kind in ('ledger','transactions'):
            assert 'Test Raju' not in str(preview)
            assert '320.00' in pdf.pages[0].extract_text()
            assert 'error' not in report(kind,handoff='whatsapp',**params)
        print('Verified',kind,len(preview['rows']),'rows')
    for name in ('vendor','dealer','stock'):
        sheet=call('daily-sheet/export',owner,date=day,sheet_type=name)
        assert load_workbook(BytesIO(sheet)).active.max_row>3
    for name in ('राजू','Test Raju'):
        preview=report('ledger',party=name,end_date=day)
        assert preview['recipient']==name
        assert report('ledger','pdf',party=name,end_date=day).startswith(b'%PDF')
    assert any(e['action']=='Prepared for whatsapp' for e in call('reports/history',owner)['events'])
    assert client.get('/api/reports/history',headers=staff).status_code==403
    assert client.get('/api/reports/export',headers={**staff,'X-Outlet-Id':shops['SOUTH']},
                      params={'report_type':'ledger','party':'Other Customer'}).status_code==403
    print('Verified all Daily Sheets, Hindi, owner history, staff and outlet restrictions')
finally:
    for h in sessions:
        client.post('/api/auth/logout',headers=h,json={})
