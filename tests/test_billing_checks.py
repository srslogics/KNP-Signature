from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest

from app import models
from app.billing_checks import daily_reconciliation, verify_bill


@pytest.fixture
def sale(db):
    outlet = models.Outlet(name="Test", code="TEST")
    db.add(outlet)
    db.flush()
    party = models.Party(name="Buyer", type="VENDOR")
    db.add(party)
    db.flush()
    common = dict(outlet_id=outlet.id, party_id=party.id, bill_number="1",
                  date=date(2026, 12, 25), payment_mode="Cash")
    bill = models.RetailBill(id=uuid4(), customer_name="Buyer", total_amount=Decimal(820),
                             ice_amount=0, paid_amount=300, outstanding_amount=520, **common)
    item = models.RetailBillItem(bill_id=bill.id, item_name="BB", amount=820, line_order=1)
    sale = models.Transaction(type="SALE", category="RETAIL", amount=820,
                              source_ref=f"retail-bill:{bill.id}:1", **common)
    payment = models.Transaction(type="PAYMENT", category="RECEIVED", amount=300,
                                 source_ref=f"retail-payment:{bill.id}", **common)
    db.add_all([bill, item, sale, payment])
    db.flush()
    return bill, item, sale, payment


def test_reconciliation_scope_and_totals(db, sale, endpoints):
    bill = sale[0]
    report = daily_reconciliation(db, {bill.outlet_id:"Test"}, bill.date)
    assert report == dict(date="2026-12-25", count=1, billed=820, received=300,
                          outstanding=520, sales=820, issues=[])
    assert daily_reconciliation(db, {uuid4():"Other"}, bill.date)["count"] == 0
    assert daily_reconciliation(db, {bill.outlet_id:"Test"}, date(2026,12,24))["count"] == 0


@pytest.mark.parametrize("fault", ["sale", "payment", "item", "wrong_party", "wrong_date",
                                   "wrong_amount", "wrong_mode", "duplicate", "bad_total"])
def test_bad_posting_flags_report_and_blocks_commit(db, sale, endpoints, fault):
    bill, item, entry, payment = sale
    if fault == "sale":
        db.delete(entry)
    elif fault == "payment":
        db.delete(payment)
    elif fault == "item":
        db.delete(item)
    elif fault == "wrong_party":
        entry.party_id = None
    elif fault == "wrong_date":
        entry.date = date(2026, 12, 24)
    elif fault == "wrong_amount":
        entry.amount = 500
    elif fault == "wrong_mode":
        payment.payment_mode = "Credit"
    elif fault == "duplicate":
        db.add(models.Transaction(type="SALE", category="RETAIL", amount=820,
            source_ref=entry.source_ref, outlet_id=bill.outlet_id, party_id=bill.party_id,
            date=bill.date, payment_mode="Cash", bill_number="1"))
    else:
        bill.outstanding_amount = 0
    assert verify_bill(db, bill)[1]
    assert daily_reconciliation(db, {bill.outlet_id:"Test"}, bill.date)["issues"]
    result = endpoints["commit_verified_retail_bill"](db, bill, "created")
    assert "error" in result
    assert db.query(models.RetailBill).count() == db.query(models.Transaction).count() == 0


def test_orphan_sale_is_reported(db, sale):
    bill = sale[0]
    db.add(models.Transaction(type="SALE", category="RETAIL", amount=77,
        source_ref=f"retail-bill:{uuid4()}:1", outlet_id=bill.outlet_id,
        date=bill.date, bill_number="2"))
    db.flush()
    result = daily_reconciliation(db, {bill.outlet_id:"Test"}, bill.date)
    assert result["sales"] == 897
    assert result["issues"][0]["number"] == "2"


def test_replay_verifies_contents_and_ledger(db, endpoints):
    outlet = models.Outlet(name="Test", code="TEST")
    db.add(outlet)
    db.commit()
    endpoints["document_request_id"] = lambda payload, db: payload["request_id"]
    endpoints["reserve_shared_document_number"] = lambda *args: "1"
    payload = dict(request_id=uuid4(), date="2026-12-25", customer_name="B",
                   items=[dict(item_name="BB", quantity=2, weight=2, rate=250)],
                   payment_mode="Cash", paid_amount=100, settlement_type="partial")
    create = endpoints["create_retail_bill"]
    first = create(payload, db, outlet)
    assert first["verified"]
    assert create(payload, db, outlet)["verified"]
    assert create(dict(payload, paid_amount=150), db, outlet)["conflict"]
    assert create(dict(payload, customer_name="Other"), db, outlet)["conflict"]
    assert db.query(models.RetailBill).count() == 1
    scope = dict(mode="single", selected=outlet)
    assert endpoints["get_ledger_by_name"]("B", "2026-12-25", "2026-12-25", db, scope)["total_balance"] == 400
    db.query(models.Transaction).filter_by(type="SALE").delete()
    db.flush()
    assert create(payload, db, outlet)["conflict"]
