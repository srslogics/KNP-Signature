from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from sqlalchemy import event

from app import models
from tests.test_stock_sheets import DAY, opening, outlet, process, scope, txn


def test_combined_reports_share_one_history_and_match_separate_results(db, endpoints, monkeypatch):
    shop = outlet(db)
    selected = scope(shop)
    opening(db, shop, 0, 0)
    txn(db, shop, "PURCHASE", 100, 100, quantity=50)
    txn(db, shop, "SALE", 20, 120, quantity=10)
    process(endpoints, db, shop, 79)
    day = str(DAY)
    period = (str(DAY - timedelta(days=6)), day, db, selected)
    expected = {key: endpoints[name](*period) for key, name in (
        ("summary", "analytics_summary"), ("trend", "get_trend"),
        ("leakage", "leakage_trend"), ("profitByItem", "profit_by_item"))}
    inventory = endpoints["inventory_by_item"](day, db, selected)["inventory"]
    history = endpoints["StockHistory"]
    calls = []
    def tracked(*args):
        calls.append(args[1])
        return history(*args)
    monkeypatch.setitem(endpoints, "StockHistory", tracked)
    assert endpoints["analytics_overview"](*period) == expected
    assert calls == [shop.id]
    dashboard = endpoints["get_dashboard"](day, db, selected, include_charts=True)
    assert dashboard["inventory"] == inventory
    assert dashboard["trend"] == expected["trend"]
    assert calls == [shop.id, shop.id]
    assert dashboard["adjusted_profit"] == 300
    assert "_histories" not in selected
    process(endpoints, db, shop, 78)
    assert expected["summary"]["adjusted_profit"] is None
    assert endpoints["analytics_overview"](day, day, db, selected)["summary"]["adjusted_profit"] == 200


def test_authentication_is_request_local_and_checks_expiry_and_outlet_access(db, endpoints):
    shop = outlet(db)
    outlet(db)
    user = models.User(username="staff", password_hash="unused", role="STAFF")
    db.add(user)
    db.flush()
    db.add(models.UserOutletAccess(user_id=user.id, outlet_id=shop.id))
    session = models.UserSession(user_id=user.id, token="local", expires_at=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=1))
    db.add(session)
    db.commit()
    statements = []
    event.listen(db.get_bind(), "before_cursor_execute", lambda *args: statements.append(args[2]))
    checked = endpoints["authenticated_user"](db, "local")
    assert checked is user
    request = SimpleNamespace(state=SimpleNamespace(authenticated_user=checked))
    assert endpoints["get_current_user"](request, db, "local") is user
    assert len(statements) == 1
    assert endpoints["get_user_accessible_outlets"](db, user) == [shop]
    assert len(statements) == 2
    user.is_active = "false"
    db.commit()
    assert endpoints["authenticated_user"](db, "local") is None
    user.is_active = "true"
    session.expires_at = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=1)
    db.commit()
    assert endpoints["authenticated_user"](db, "local") is None
    assert endpoints["authenticated_user"](db, "missing") is None


def test_outstanding_batches_partial_bills_and_matches_each_ledger(db, endpoints):
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4

    shop = outlet(db)
    day = date(2026, 12, 26)
    expected = {}
    for i in range(12):
        party = models.Party(name=f"Shop {i}", type="VENDOR")
        db.add(party)
        db.flush()
        common = dict(date=day, outlet_id=shop.id, party_id=party.id, bill_number=str(i))
        bill = models.RetailBill(id=uuid4(), total_amount=150, paid_amount=50, outstanding_amount=100, **common)
        db.add(bill)
        rows = [
            models.Transaction(type="SALE", amount=75, category="RETAIL",
                               source_ref=f"retail-bill:{bill.id}:{line}", **common)
            for line in (1, 2)
        ] + [
            models.Transaction(type="PAYMENT", category="RECEIVED", amount=50,
                               source_ref=f"retail-payment:{bill.id}", **common),
            models.Transaction(type="PAYMENT", category="RECEIVED", amount=Decimal("2.25"),
                               source_ref=f"retail-payment:{uuid4()}", **common),
        ]
        db.add_all(rows)
        db.flush()
        full, ledger = endpoints["build_ledger"](db, rows, as_of=day)
        fast, empty = endpoints["build_ledger"](db, rows, as_of=day, balances_only=True)
        assert full == fast and ledger and not empty
        assert fast["balance"] == Decimal("97.75")
        expected[party.name] = float(full["balance"])
    statements = []
    event.listen(db.get_bind(), "before_cursor_execute", lambda *args: statements.append(args[2]))
    result = endpoints["export_report"]("outstanding", file_format="json", end_date=str(day),
                                         db=db, scope=scope(shop))
    assert {r["Party"]: r["Net Outstanding"] for r in result["rows"]} == expected
    assert len(statements) <= 4


def test_ledger_pages_keep_full_summary_and_running_balances(db, endpoints):
    from datetime import date

    shop = outlet(db)
    party = models.Party(name="Buyer", type="VENDOR")
    db.add(party)
    db.flush()
    db.add(models.PartyAlias(party_id=party.id, alias="Buyer", normalized_alias="buyer"))
    for i in range(205):
        db.add(models.Transaction(outlet_id=shop.id, party_id=party.id, date=date(2026, 12, 25),
                                  type="SALE", amount=i + 1, bill_number=str(i)))
    db.commit()
    read = endpoints["get_ledger_by_name"]
    args = dict(name="Buyer", db=db, scope=scope(shop), end_date="2026-12-25")
    full = read(**args)
    pages = [read(**args, page=i, page_size=100) for i in range(3)]
    assert [len(page["ledger"]) for page in pages] == [100, 100, 5]
    assert [row for page in reversed(pages) for row in page["ledger"]] == full["ledger"]
    for page in pages:
        assert page["summary"] == full["summary"]
        assert page["total_balance"] == full["total_balance"]
    assert "error" in read(**args, page_size=0)
    assert "error" in read(**args, page=-1)
