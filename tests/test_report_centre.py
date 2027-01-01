from datetime import date, datetime
from io import BytesIO
from zipfile import ZipFile
from uuid import uuid4

from openpyxl import load_workbook
from pypdf import PdfReader
from app import models as m
from app.report_checks import reconciles
from app.report_layout import images
from tests.test_stock_sheets import outlet,scope,txn


def client(db,shop,name,amount):
    p=m.Party(name=name,type="VENDOR")
    db.add(p)
    db.flush()
    db.add(m.PartyAlias(party_id=p.id,alias=name,normalized_alias=name.lower().replace(" ","")))
    txn(db,shop,"SALE",amount=amount,party_id=p.id,date=date(2026,12,30))
    return p


def test_private_customer_statement(db,endpoints):
    shop,other=outlet(db),outlet(db)
    p=client(db,shop,"Test Raj",320)
    client(db,shop,"Test Raju",800)
    client(db,other,"South",100)
    def report(kind,name,**kw):
        return endpoints["export_report"](kind,"json",party=name,end_date="2026-12-30",
                                          db=db,scope=scope(shop),**kw)
    for kind in ("ledger","transactions"):
        for partial in ("T","Test Ra","South","%_"):
            assert "error" in report(kind,partial)
    result=report("transactions",p.name)
    assert [r["Party"] for r in result["rows"]]==["Test Raj"]
    assert report("ledger",p.name)["rows"][-1]["Active Balance"]==320
    txn(db,shop,"SALE",party_id=p.id,amount=30,date=date(2026,12,30))
    assert "error" in report("transactions",p.name,revision=result["revision"])
    assert "error" in report("summary",None,user=m.User(role="STAFF"))
    assert "error" in report("outstanding",None,handoff="whatsapp")
    assert report("outstanding",None,start_date="2026-12-29")["meta_rows"][0].count("As of 2026-12-30")==1
    txn(db,shop,"SALE",party_id=p.id,amount=5,date=date(2026,12,30),source_ref=f"retail-bill:{uuid4()}:1")
    assert "reconcile" in report("ledger",p.name)["error"]


def test_layout(endpoints):
    cols=["Date","Sales","Purchase","Profit","Adjusted Profit","Payment Received","Payment Paid","Opening"]
    rows=[dict(Date="31/12/2026",Sales=2055576.23) for _ in range(125)]
    pdf=endpoints["build_simple_pdf"]("राजू",cols,rows,["North outlet"])
    pages=PdfReader(BytesIO(pdf)).pages
    assert len(pages)>1
    texts=[p.extract_text() for p in pages]
    assert all("North outlet" in t and "Page " in t for t in texts)
    assert sum(t.count("20,55,576.23") for t in texts)==125
    with ZipFile(BytesIO(images(pdf))) as z:
        assert len(z.namelist())==len(pages)
        assert all(z.read(n).startswith(b"\x89PNG") for n in z.namelist())
    x=endpoints["report_response"]([{"Party":"=1+1","Details":"detail "*15}],
                                   ["Party","Details"],"report","excel","Test")
    sheet=load_workbook(BytesIO(x.body)).active
    assert sheet["A3"].data_type=="s" and sheet["B3"].alignment.wrap_text
    assert sheet.page_setup.fitToWidth==1


def test_historical_receipt_and_bill(db,endpoints):
    shop=outlet(db)
    party=client(db,shop,"Example",200)
    day=date(2026,12,31)
    base=dict(date=day,party_id=party.id,outlet_id=shop.id)
    bill=m.RetailBill(**base,bill_number="12",total_amount=300,paid_amount=50,outstanding_amount=250)
    receipt=m.PaymentReceipt(**base,receipt_number="13",direction="RECEIVED",amount=150)
    db.add_all([bill,receipt])
    db.flush()
    for hour,kind,value,ref,num in [(9,"SALE",300,f"retail-bill:{bill.id}:1","12"),
                                   (10,"PAYMENT",50,f"retail-payment:{bill.id}","12"),
                                   (11,"PAYMENT",150,f"payment-receipt:{receipt.id}","13"),
                                   (12,"SALE",100,"","14")]:
        db.add(m.Transaction(**base,type=kind,amount=value,source_ref=ref,bill_number=num,
               created_at=datetime(2026,12,31,hour),category="RECEIVED" if kind=="PAYMENT" else "RETAIL"))
    db.commit()
    assert endpoints["document_balances"](db,bill)==(200,450)
    assert endpoints["document_balances"](db,receipt,True)==(450,300)


def test_ledger_mismatch():
    assert not reconciles({"balance":5},{"balance":8},[dict(delta=2,balance=7)],False)


def test_saved_manual_entry_rechecks_contact(db,endpoints):
    shop=outlet(db)
    user=m.User(id=uuid4(),role="OWNER")
    p=client(db,shop,"Buyer",320)
    p.phone="9000000000"
    db.commit()
    result=endpoints["create_vendor_entries"]({"rows":[dict(vendor=p.name,hen_type="BB",
        nag=1,kgs=3,rate_per_kg=130)]},"2026-12-31",db,shop)
    key=result["saved_ids"]["1"]
    def preview(**kwargs):
        return endpoints["share_document"](dict(id=key,kind="entry",**kwargs),db,user,scope(shop),shop)
    first=preview()
    assert first["document"]["old_balance"]==320 and first["document"]["total"]==390
    assert preview(revision=first["revision"])["phone"]==p.phone
    p.phone="9000000001"
    db.commit()
    assert "error" in preview(revision=first["revision"])


def test_active_balance_across_bill_payment_and_reprint(db, endpoints):
    from decimal import Decimal
    shop = outlet(db)
    party = client(db, shop, "Example", Decimal("47751.44"))
    party.phone = "9000000000"
    txn(db, shop, "PAYMENT", date=date(2026,12,30), party_id=party.id,
        category="PAID", amount=15896)
    base = dict(date=date(2026,12,31), party_id=party.id, outlet_id=shop.id)
    bill = m.RetailBill(**base, bill_number="58", outstanding_amount=Decimal("2462.95"))
    incoming = m.PaymentReceipt(**base, party_name=party.name, receipt_number="59",
                                direction="RECEIVED", amount=25000)
    outgoing = m.PaymentReceipt(**base, party_name=party.name, receipt_number="61",
                                direction="PAID", amount=1)
    db.add_all([bill, incoming, outgoing])
    db.flush()
    db.add(m.Transaction(**base, type="SALE", category="RETAIL", amount=bill.outstanding_amount,
                         bill_number="58", source_ref=f"retail-bill:{bill.id}:1",
                         created_at=datetime(2026,12,31,9)))
    for hour, r in enumerate([incoming, outgoing], 10):
        db.add(m.Transaction(**base, type="PAYMENT", category=r.direction, amount=r.amount,
                             bill_number=r.receipt_number, source_ref=f"payment-receipt:{r.id}",
                             created_at=datetime(2026,12,31,hour)))
    db.commit()
    assert endpoints["document_balances"](db, bill) == (63647.44, 66110.39)
    for r, expected in [(incoming,(66110.39,41110.39)), (outgoing,(41110.39,41111.39))]:
        saved = endpoints["get_payment_receipt"](r.id, db, shop)
        assert saved["balance_verified"]
        assert (saved["old_balance"], saved["balance_after"]) == expected
        shared = endpoints["share_document"](dict(kind="receipt",id=str(r.id)),db,
                    m.User(id=uuid4(),role="OWNER"),scope(shop),shop)
        assert shared["document"] == saved


def test_bill_number_override_keeps_profile_and_ledger(db, endpoints):
    shop = outlet(db)
    p = client(db, shop, "Buyer", 320)
    owner = m.User(id=uuid4(), role="OWNER")
    p.phone = "9000000001"
    db.commit()
    endpoints["document_request_id"] = lambda payload, db: payload["request_id"]
    endpoints["reserve_shared_document_number"] = lambda *args: "52"
    payload = dict(request_id=uuid4(), date="2026-12-31", customer_name=p.name,
                   customer_phone="9000000002", payment_mode="Credit", paid_amount=0,
                   items=[dict(item_name="BB", quantity=1, weight=2, rate=250)])
    create = endpoints["create_retail_bill"]
    bill = create(payload, db, shop)["bill"]
    assert create(payload, db, shop)["verified"]
    assert create(dict(payload,customer_phone="9000000003"),db,shop)["conflict"]
    assert p.phone == "9000000001" and p.address is None
    def share(**kw):
        return endpoints["share_document"](dict(kind="bill",id=bill["id"],phone="9000000009",**kw),
                                            db,owner,scope(shop),shop)
    before = share()
    assert before["phone"] == "9000000002"
    assert before["document"]["party_balance"] == 820
    ids = {r.id for r in db.query(m.Transaction)}
    def edit(phone):
        result = endpoints["update_retail_bill"](payload["request_id"],
            dict(payload,bill_number="52",customer_phone=phone,customer_address="Local"),db,owner,shop)
        assert result["verified"]
        assert {r.id for r in db.query(m.Transaction)} == ids
    edit("9000000003")
    assert "error" in share(revision=before["revision"])
    assert share()["phone"] == "9000000003" and p.phone == "9000000001"
    assert p.address is None
    edit("")
    assert share()["phone"] == p.phone
    p.phone = None
    db.commit()
    assert "error" in share()
    edit("9000000004")
    assert share()["phone"] == "9000000004" and p.phone is None
