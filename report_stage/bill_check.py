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
        page.fill('#retailCustomerName',name)
        page.fill('#retailCustomerPhone','9000000000')
        for field,value in [('ItemName','BB'),('Qty','15'),('Weight','19.4'),('Rate','157.15')]:
            page.fill('#retailRegularRows .retail'+field,value)
        reviews=[]
        writes=[]
        tabs_at_review=[]
        page.evaluate("""() => {
            const open = window.open.bind(window);
            window.targets = [];
            window.open = (url,...options) => {
              window.targets.push(url);
              return window.blockPopup ? null : open(url,...options);
            };
        }""")
        def review(dialog):
            tabs_at_review.append(len(context.pages))
            reviews.append(dialog.message)
            if len(reviews)==1:
                dialog.dismiss()
            else:
                dialog.accept()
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
        page.click('#retailWhatsApp')
        page.get_by_text("WhatsApp cancelled.",exact=False).wait_for()
        assert page.evaluate("window.targets")==[] and context.pages==[page]
        for attempt in range(2):
            if attempt==1:
                page.evaluate("window.blockPopup=true")
            with context.expect_page(timeout=6000) as tab:
                page.click('#retailWhatsApp')
                if attempt==1:
                    page.get_by_role("link",name="Open WhatsApp").click()
            popup=tab.value
            try:
                popup.wait_for_url(root+'sharing-disabled/**',timeout=6000,wait_until="commit")
            except Exception:
                print(errors,reviews,page.locator('body').inner_text()[-550:])
                raise
            message=parse_qs(urlparse(popup.url).query)['text'][0]
            assert 'Active Balance: Rs 3048.71' in message and name in message
            popup.close()
        assert len(writes)==(2 if width==390 else 1) and len(reviews)==3 and not errors,(len(writes),errors)
        assert len({w["request_id"] for w in writes})==1
        report=page.evaluate("""name => apiCall('/reports/export?report_type=ledger&file_format=json&party='+encodeURIComponent(name))""",name)
        assert len(report['rows'])==2 and report['rows'][-1]['Active Balance']==3048.71
        assert reviews[0]==reviews[1]==reviews[2]
        assert tabs_at_review==[1,1,1],tabs_at_review
        targets=page.evaluate("window.targets")
        assert len(targets)==2 and all(url.startswith('/sharing-disabled/') for url in targets),targets
        page.evaluate("fetch('/api/auth/logout',{method:'POST',headers:buildReportHeaders()}).then(r=>r.status)")
        context.close()
        print('Verified one save, two reviewed handoffs',width)
    browser.close()
