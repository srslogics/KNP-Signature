"""Local queue test only. Never connects to the KNP database."""
import json
from urllib.request import Request, build_opener, ProxyHandler

client = build_opener(ProxyHandler({}))


def request(path, body=None):
    req = Request("http://127.0.0.1:9876" + path, headers={"Content-Type": "application/json"},
                  data=json.dumps(body).encode() if body else None)
    with client.open(req, timeout=10) as response:
        return json.load(response)


def main():
    health = request("/health")
    if health.get("bridge") != "KNP-thermal-2" or not health.get("qr"):
        raise RuntimeError("Wrong bridge version or QR missing")
    name = request("/printers")["default_printer"]
    print("Windows default printer:", name)
    if not name or input("Only for an ESC/POS thermal printer. Type PRINT for one test slip: ").strip() != "PRINT":
        print("Cancelled.")
        return
    result = request("/print/retail", {
        "shop": {"name": "KNP TEST ONLY", "address": "NOT A SALE - DO NOT PAY"},
        "bill": {"bill_number": "TEST", "date": "TEST", "cashier_name": "Printer check",
                 "items": [{"item_name": "Regular test", "nag": 2, "weight": 2, "rate": 100, "amount": 200},
                           {"item_name": "Dressed test", "line_type": "DRESSED", "weight": 1, "rate": 50, "amount": 50}],
                 "total_amount": 250, "total_nag": 2, "total_weight": 3, "paid_amount": 250,
                 "running_balance": 0, "notes": "TEST ONLY - DO NOT PAY"}})
    print("Spooler accepted job for", result["printer"])
    print("Check paper, both items, 250.00 total, 0.00 balance, QR and cut. Do not pay.")


if __name__ == "__main__":
    main()
