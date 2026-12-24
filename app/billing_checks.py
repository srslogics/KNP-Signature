"""Cross-check retail headers, item rows and ledger postings without changing history."""
from collections import defaultdict

from sqlalchemy import or_

from app import models


def bill_issues(bill, items, postings):
    issues = []
    if not items or any(i.amount is None for i in items) or sum(i.amount for i in items) + (bill.ice_amount or 0) != bill.total_amount:
        issues.append("Items and ice do not match bill total")
    if (None in (bill.paid_amount, bill.outstanding_amount, bill.total_amount) or
            bill.paid_amount < 0 or bill.outstanding_amount < 0 or
            bill.total_amount - bill.paid_amount != bill.outstanding_amount):
        issues.append("Payment and outstanding do not match total")
    if (bill.customer_name or bill.outstanding_amount) and not bill.party_id:
        issues.append("Missing ledger party")

    expected = {}
    for item in items:
        category = "RETAIL DRESSED" if item.line_type == "DRESSED" else "RETAIL"
        expected[f"retail-bill:{bill.id}:{item.line_order}"] = ("SALE", category, item.amount)
    if len(expected) != len(items):
        issues.append("Duplicate item number")
    if bill.ice_amount:
        dressed = any(i.line_type == "DRESSED" for i in items)
        expected[f"retail-bill:{bill.id}:ice"] = (
            "SALE", "RETAIL DRESSED" if dressed else "RETAIL", bill.ice_amount)
    # Fully paid sales are settled by the ledger from the bill itself.
    if bill.outstanding_amount and bill.paid_amount:
        expected[f"retail-payment:{bill.id}"] = ("PAYMENT", "RECEIVED", bill.paid_amount)
    for row in postings:
        if (row.party_id, row.outlet_id, row.date, row.bill_number) != (
                bill.party_id, bill.outlet_id, bill.date, bill.bill_number):
            issues.append("Ledger party, outlet, date or number differs")
        if expected.pop(row.source_ref, None) != (row.type, row.category, row.amount):
            issues.append("Unexpected, duplicate or mismatched ledger posting")
        if row.payment_mode != bill.payment_mode:
            issues.append("Payment mode differs")
    if expected:
        issues.append("Missing ledger posting")
    return list(dict.fromkeys(issues))


def verify_bill(db, bill):
    db.flush()
    items = db.query(models.RetailBillItem).filter_by(bill_id=bill.id).order_by(
        models.RetailBillItem.line_order).all()
    tx = models.Transaction
    postings = db.query(tx).filter(or_(
        tx.source_ref.like(f"retail-bill:{bill.id}:%"),
        tx.source_ref == f"retail-payment:{bill.id}",
    )).all()
    return items, bill_issues(bill, items, postings)


def daily_reconciliation(db, outlets, day):
    bills = db.query(models.RetailBill).filter(
        models.RetailBill.outlet_id.in_(outlets), models.RetailBill.date == day).all()
    items, postings = defaultdict(list), defaultdict(list)
    if bills:
        for item in db.query(models.RetailBillItem).filter(
                models.RetailBillItem.bill_id.in_([b.id for b in bills])):
            items[item.bill_id].append(item)
    tx = models.Transaction
    rows = db.query(tx).filter(tx.outlet_id.in_(outlets), tx.date == day, or_(
        tx.source_ref.like("retail-bill:%"), tx.source_ref.like("retail-payment:%"),
        (tx.type == "SALE") & tx.category.in_(["RETAIL", "RETAIL DRESSED"]),
    )).all()
    for row in rows:
        postings[(row.source_ref or "").partition(":")[2].partition(":")[0]].append(row)
    issues = []
    for bill in bills:
        errors = bill_issues(bill, items[bill.id], postings.pop(str(bill.id), []))
        if errors:
            issues.append(dict(outlet=outlets[bill.outlet_id], number=bill.bill_number,
                               amount=bill.total_amount, reason=", ".join(errors)))
    for group in postings.values():
        for row in group:
            issues.append(dict(outlet=outlets[row.outlet_id], number=row.bill_number,
                               amount=row.amount, reason="Ledger posting without a matching bill"))
    return dict(date=str(day), count=len(bills), issues=issues,
                billed=sum(b.total_amount or 0 for b in bills),
                received=sum(b.paid_amount or 0 for b in bills),
                outstanding=sum(b.outstanding_amount or 0 for b in bills),
                sales=sum(r.amount or 0 for r in rows if r.type == "SALE"))
