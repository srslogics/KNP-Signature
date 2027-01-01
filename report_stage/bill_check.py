"""Synthetic browser smoke checks. Block all external navigation."""
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import uuid4
import json
from playwright.sync_api import sync_playwright

root='http://127.0.0.1:18766/'
state=Path.home()/'.knp-reports'
with sync_playwright() as driver:
    browser=driver.chromium.launch(channel='chrome',headless=True)
    for width in (1280,390):
        context=browser.new_context(viewport=dict(width=width,height=900))
        context.route('**/*',lambda r:r.continue_() if r.request.url.startswith(root) else r.abort())
        context.route(root+"sharing-disabled/**",lambda r:r.fulfill(status=200,body="Simulated WhatsApp"))
        page=context.new_page()
        page.set_default_timeout(6000)
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(root)
        assert 'STAGING' in page.locator('body').inner_text()
        page.fill('#authUsername','demoowner')
        page.fill('#authPassword',json.loads((state/'access.json').read_text())['demoowner'])
        page.click('button[onclick="loginUser()"]')
        page.select_option('#outletSwitcher',label='TEST • North')
        name='Test Share '+uuid4().hex[:8]
        page.evaluate("loadPage('retail')")
        # Seed an existing customer, then bill a different number.
        seed=page.evaluate("""name => apiCall('/retail-bills','POST',JSON.stringify({
            date:document.querySelector('#retailDate').value,customer_name:name,
            customer_phone:'9000000001',payment_mode:'Credit',paid_amount:0,
            items:[{item_name:'BB',nag:1,weight:1,rate:100}]
        }),{'Content-Type':'application/json'})""",name)
        assert seed['verified']
        page.fill('#retailCustomerName',name)
        page.fill('#retailCustomerPhone','9000000000')
        for field,value in [('ItemName','BB'),('Qty','15'),('Weight','19.4'),('Rate','157.15')]:
            page.fill('#retailRegularRows .retail'+field,value)
        page.evaluate("name => hydrateRetailCustomerProfile(name)",name)
        assert page.input_value('#retailCustomerPhone')=='9000000000'
        reviews=[]
        writes=[]
        page.evaluate("""() => {
            const open = window.open.bind(window);
            window.targets = [];
            window.shareLoaders = 0;
            const show = window.showLoading;
            window.showLoading = (...args) => {
              if (sharingRetailBill) window.shareLoaders++;
              return show(...args);
            };
            window.open = (url,...options) => {
              window.targets.push(url);
              return window.blockPopup ? null : open(url,...options);
            };
        }""")
        def review(dialog):
            reviews.append(dialog.message)
            dialog.dismiss()
        page.on("dialog",review)
        page.on("request",lambda req:writes.append(req.post_data_json) if req.url.endswith('/api/retail-bills') and req.method=='POST' else None)
        if width==390:
            # Commit in PostgreSQL, then simulate losing the response on the way back.
            def drop_response(route):
                response=route.fetch()
                assert response.json()["verified"]
                route.abort()
            page.route(root+"api/retail-bills",drop_response,times=1)
            page.click('#retailWhatsApp')
            page.locator("#retailOfflineBanner").get_by_text("Sync Now",exact=True).wait_for()
            assert not reviews
        assert page.evaluate("window.targets")==[] and context.pages==[page]
        with context.expect_page(timeout=6000) as tab:
            page.click('#retailWhatsApp')
        popup=tab.value
        popup.wait_for_url(root+'sharing-disabled/**',timeout=6000,wait_until="commit")
        message=parse_qs(urlparse(popup.url).query)['text'][0]
        assert urlparse(popup.url).path=='/sharing-disabled/919000000000'
        assert 'Active Balance: Rs 3148.71' in message and name in message
        popup.close()
        assert not reviews and not errors,(reviews,errors)
        assert page.evaluate("window.shareLoaders")==0
        targets=page.evaluate("window.targets")
        assert len(targets)==1 and targets[0].startswith('/sharing-disabled/'),targets
        report=page.evaluate("""name => apiCall('/reports/export?report_type=ledger&file_format=json&party='+encodeURIComponent(name))""",name)
        assert len(report['rows'])==3 and report['rows'][-1]['Active Balance']==3148.71
        profile=page.evaluate("name => fetchRetailPartyProfile(name)",name)
        assert profile['phone']=='9000000001'
        page.fill('#retailCustomerPhone','9000000002')
        page.evaluate("window.blockPopup=true")
        page.click('#retailWhatsApp')
        page.wait_for_url(root+'sharing-disabled/**',timeout=6000)
        assert urlparse(page.url).path=='/sharing-disabled/919000000002'
        assert parse_qs(urlparse(page.url).query)['text'][0]==message
        assert len(writes)==(2 if width==390 else 1) and not reviews and not errors,(len(writes),errors)
        assert len({w["request_id"] for w in writes})==1
        page.go_back()
        page.evaluate("fetch('/api/auth/logout',{method:'POST',headers:buildReportHeaders()}).then(r=>r.status)")
        context.close()
        print('Verified direct opening and blocked-popup fallback without confirmation',width)
    browser.close()
