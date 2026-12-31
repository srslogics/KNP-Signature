"""Synthetic browser smoke checks. Block all external navigation."""
from pathlib import Path
import json
from playwright.sync_api import sync_playwright

root='http://127.0.0.1:18766/'
state=Path.home()/'.knp-reports'
with sync_playwright() as driver:
    browser=driver.chromium.launch(channel='chrome',headless=True)
    for width in (1280,390):
        context=browser.new_context(viewport=dict(width=width,height=900))
        context.route('**/*',lambda r:r.continue_() if r.request.url.startswith(root) else r.abort())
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
        page.evaluate("loadPage('reports')")
        page.fill('#reportParty','Test Raj')
        page.click('#reportReview')
        page.wait_for_selector('#reportPreview table')
        assert '320.00' in page.inner_text('#reportPreview') and 'Test Raju' not in page.inner_text('#reportPreview')
        for fmt in ('PDF','Excel'):
            with page.expect_download() as dl:
                page.get_by_text('Download '+fmt,exact=True).click()
            assert dl.value.path().stat().st_size>1000
        page.get_by_text('Preview images',exact=True).click()
        page.wait_for_selector('.report-pages img')
        page.wait_for_function("document.querySelector('.report-pages img').naturalWidth>500")
        page.locator('.report-pages img').screenshot(path=str(state/f'preview-{width}.png'))
        page.on("dialog",lambda d:d.accept())
        with page.expect_download() as png:
            page.locator('.report-pages').get_by_text("WhatsApp",exact=True).click()
        assert png.value.path().read_bytes().startswith(b'\x89PNG')
        assert all(p.url.startswith(root) or p.url=='about:blank' for p in context.pages)
        page.fill('#reportParty','Test Ra')
        assert not page.inner_text('#reportPreview')
        page.click('#reportReview')
        page.get_by_text('Party not found',exact=True).wait_for()
        page.get_by_text('Recent activity',exact=True).click()
        page.wait_for_selector('#reportPreview tbody tr')
        assert not errors,errors
        page.evaluate("fetch('/api/auth/logout',{method:'POST',headers:buildReportHeaders()}).then(r=>r.status)")
        context.close()
        print("Browser checks passed",width)
    browser.close()
