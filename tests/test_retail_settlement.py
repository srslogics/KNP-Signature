from decimal import Decimal

import pytest


@pytest.mark.parametrize("mode", ["Cash", "Online", "Bank"])
def test_partial_payment_keeps_collection_mode(endpoints, mode):
    payload = dict(settlement_type="partial", payment_mode=mode, paid_amount="300")
    assert endpoints["retail_settlement"](payload, Decimal("820"), "Buyer") == {
        "paid_amount": Decimal("300"), "payment_mode": mode,
    }


@pytest.mark.parametrize("amount", [None, "", " ", "0", "-1", "820", "900"])
def test_invalid_part_payment_is_not_a_full_payment(endpoints, amount):
    payload = dict(settlement_type="partial", payment_mode="Cash", paid_amount=amount)
    assert "error" in endpoints["retail_settlement"](payload, Decimal("820"), "Buyer")


def test_legacy_bills_keep_full_cash_and_unpaid_credit_defaults(endpoints):
    settle = endpoints["retail_settlement"]
    assert settle({}, Decimal("820"), "")["paid_amount"] == 820
    assert settle({"payment_mode": "Credit"}, Decimal("820"), "Buyer")["paid_amount"] == 0
    assert settle({"paid_amount": 300}, Decimal("820"), "Buyer")["payment_mode"] == "Cash"
    assert "error" in settle({"payment_mode": "Credit", "paid_amount": 300}, Decimal("820"), "Buyer")
