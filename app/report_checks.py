"""Verify the exported movement independently of the displayed running totals."""
from decimal import Decimal

def reconciles(opening, closing, rows, modern):
    def d(value):
        return Decimal(str(value))
    def same(left,right):
        return abs(left-d(right)) < Decimal("0.000001")
    if modern:
        ar, ap = d(opening["receivable"]), d(opening["payable"])
        for row in rows:
            move = d(row["debit"])-d(row["credit"])
            if row["account"]=="RECEIVABLE":
                ar += move
                current = ar
            elif row["account"]=="PAYABLE":
                ap -= move
                current = ap
            else:
                return False
            if not same(current,row["account_balance"]) or not same(ar-ap,row["net_balance"]):
                return False
        return same(ar,closing["receivable"]) and same(ap,closing["payable"]) and same(ar-ap,closing["net"])
    balance = d(opening["balance"])
    for row in rows:
        balance += d(row["delta"])
        if not same(balance,row["balance"]):
            return False
    return same(balance,closing["balance"])


def customer_postings(db, party_id, outlet_id, end):
    """Match all referenced bills to lines and payments, including missing sales."""
    from collections import defaultdict
    from app.models import RetailBill, RetailBillItem, Transaction
    from app.billing_checks import bill_issues
    from app.finance import retail_bill_id_from_source_ref
    bills = db.query(RetailBill).filter_by(outlet_id=outlet_id,party_id=party_id)
    postings = db.query(Transaction).filter_by(outlet_id=outlet_id,party_id=party_id).filter(
        Transaction.source_ref.like("retail-bill:%") | Transaction.source_ref.like("retail-payment:%"))
    if end:
        bills = bills.filter(RetailBill.date<=end)
        postings = postings.filter(Transaction.date<=end)
    lines, events = defaultdict(list),defaultdict(list)
    for item in db.query(RetailBillItem).filter(RetailBillItem.bill_id.in_(bills.with_entities(RetailBill.id))):
        lines[item.bill_id].append(item)
    for txn in postings:
        events[retail_bill_id_from_source_ref(txn.source_ref)].append(txn)
    for bill in bills:
        if bill_issues(bill,lines[bill.id],events.pop(str(bill.id),[])):
            return False
    return not events
