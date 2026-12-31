import json
import re
import sys
import threading
from http.client import HTTPConnection
from unittest.mock import MagicMock

import pytest

import print_bridge as bridge


@pytest.fixture
def spool(monkeypatch):
    fake = MagicMock()
    fake.GetDefaultPrinter.return_value = "TVS test"
    fake.WritePrinter.side_effect = lambda handle, data: len(data)
    monkeypatch.setitem(sys.modules, "win32print", fake)
    return fake


@pytest.fixture
def service(spool):
    with bridge.ThreadingHTTPServer((bridge.HOST, 0), bridge.Handler) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield HTTPConnection(*server.server_address, timeout=3)
        finally:
            server.shutdown()
            thread.join()


def test_bridge_preflight_and_queue(service, spool):
    headers = {"Origin": bridge.ORIGIN, "Content-Type": "application/json"}
    service.request("OPTIONS", "/print/retail", headers=headers)
    res = service.getresponse()
    assert res.status == 204
    assert res.getheader("Access-Control-Allow-Origin") == bridge.ORIGIN
    assert res.getheader("Access-Control-Allow-Private-Network") == "true"
    res.read()
    for origin, body, expected in [
        ("https://unrelated.example", "{}", 403), (bridge.ORIGIN, "bad", 400),
        (bridge.ORIGIN, "{}", 400),
        (bridge.ORIGIN, '{"bill":{"items":[{"item_name":"Chicken","amount":150}],"total_amount":150}}', 200)
    ]:
        service.request("POST", "/print/retail", body, {**headers, "Origin": origin})
        res = service.getresponse()
        result = json.load(res)
        assert res.status == expected
    assert result["printer"] == "TVS test"
    spool.WritePrinter.assert_called_once()
    spool.EndDocPrinter.assert_called_once()
    spool.ClosePrinter.assert_called_once()


def test_abort_partial_write(spool):
    spool.WritePrinter.side_effect = lambda handle, data: len(data) - 1
    with pytest.raises(IOError):
        bridge.print_raw(b"example")
    spool.AbortPrinter.assert_called_once()
    spool.EndDocPrinter.assert_not_called()
    spool.ClosePrinter.assert_called_once()


@pytest.mark.parametrize("kind", ["STANDARD", "DRESSED"])
def test_large_lines_and_customer_advance(monkeypatch, kind):
    monkeypatch.setattr(bridge, "payment_qr_block", lambda: b"")
    result = bridge.build_retail_bytes({"bill": {
        "items": [dict(item_name="A"*65, nag=200, weight=1951.3, rate=146.25,
                       amount=285377.63, line_type=kind)],
        "total_amount": 285387.63, "ice_amount": 10, "items_subtotal_amount": 285377.63,
        "outstanding_amount": 100, "running_balance": 0, "notes": "text\x1dV\x00"
    }})
    assert result.startswith(bridge.esc_init()) and result.endswith(bridge.esc_cut())
    assert result.count(bridge.esc_cut()) == 1
    assert re.search(rb"Previous Balance +-100\.00", result)
    assert re.search(rb"Active Balance +0\.00", result)
    assert b"285377.63" in result and b"285387.63" in result
    clean = re.sub(rb"\x1b[Ea].|\x1d!.|\x1b@|\x1dV\x00", b"", result)
    assert max(map(len, clean.splitlines())) <= 42


@pytest.mark.parametrize("direction,label", [("PAID", b"Payment Voucher"), ("RECEIVED", b"Payment Receipt")])
def test_receipt_balances(direction, label):
    data = bridge.build_payment_receipt_bytes({"receipt": {
        "direction": direction, "amount": 200, "old_balance": 700, "balance_after": 500}})
    assert b"Active Balance" in data and label in data and b"700.00" in data and b"500.00" in data and b"200.00" in data
    assert data.endswith(bridge.esc_cut())


def test_invoice_style_separates_nag_and_kg_and_keeps_paise(monkeypatch):
    monkeypatch.setattr(bridge, "payment_qr_block", lambda: b"QR-IMAGE")
    paper = bridge.build_retail_bytes({"bill": {
        "date": "2026-12-28", "time": "16:09:23", "bill_number": "13",
        "items": [dict(item_name="CB", nag=2, weight=2.65, rate=190, amount=503.5)],
        "total_nag": 2, "total_weight": 2.65, "total_amount": 503.5, "paid_amount": 503.5}})
    assert b"28-12-2026" in paper and b"16:09:23" in paper
    assert re.search(rb"SL +ITEM +NAG +KGS +RATE +AMOUNT", paper)
    assert re.search(rb"1 +CB +2 +2\.650 +190\.00 +503\.50", paper)
    assert re.search(rb"TOTAL +503\.50", paper)
    assert b"Cash Payment" not in paper
    assert b"UPI Payment" in bridge.build_retail_bytes({"bill": {"payment_mode": "UPI", "items": []}})
    assert paper.index(b"Visit Again") < paper.index(b"QR-IMAGE")
