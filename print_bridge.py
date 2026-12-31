import json
import sys
import textwrap
import threading
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


HOST = "127.0.0.1"
PORT = 9876
CHARS_PER_LINE = 42
QR_IMAGE_PATH = Path(__file__).resolve().parent / "frontend" / "assets" / "payment-qr.png"
QR_UPI_ID = "soney.1105-1@okicici"


def esc_init() -> bytes:
    return b"\x1b@"


def esc_align(mode: str) -> bytes:
    mapping = {"left": 0, "center": 1, "right": 2}
    return b"\x1ba" + bytes([mapping.get(mode, 0)])


def esc_bold(enabled: bool) -> bytes:
    return b"\x1bE" + (b"\x01" if enabled else b"\x00")


def esc_double(enabled: bool) -> bytes:
    return b"\x1d!" + (b"\x11" if enabled else b"\x00")


def esc_feed(lines: int = 1) -> bytes:
    return b"\n" * max(1, int(lines))


def esc_cut() -> bytes:
    return b"\x1dV\x00"


def esc_raster_image(image_bytes: bytes, width_bytes: int, height: int) -> bytes:
    return b"\x1dv0\x00" + bytes([width_bytes % 256, width_bytes // 256, height % 256, height // 256]) + image_bytes


def encode_line(text: str) -> bytes:
    clean = "".join(ch if ch.isprintable() else " " for ch in str(text))
    lines = [clean] if len(clean) <= CHARS_PER_LINE else wrap_text(clean, CHARS_PER_LINE)
    return ("\n".join(lines) + "\n").encode("cp437", errors="replace")


def money(value: Any) -> str:
    try:
        return f"{float(value or 0):.2f}"
    except Exception:
        return "0.00"


def decimal3(value: Any) -> str:
    try:
        return f"{float(value or 0):.3f}"
    except Exception:
        return "0.000"


def integerish(value: Any) -> str:
    try:
        num = float(value or 0)
    except Exception:
        return "0"
    return str(int(num)) if num.is_integer() else str(num)


def hr() -> str:
    return "-" * CHARS_PER_LINE


def center(text: str) -> bytes:
    return esc_align("center") + encode_line(text) + esc_align("left")


@lru_cache(maxsize=1)
def _load_qr_image_bytes() -> bytes:
    try:
        from PIL import Image  # type: ignore
    except Exception:
        return b""

    if not QR_IMAGE_PATH.exists():
        return b""

    try:
        image = Image.open(QR_IMAGE_PATH).convert("L")
    except Exception:
        return b""

    max_width = 220
    if image.width > max_width:
        scale = max_width / float(image.width)
        resized_height = max(1, int(image.height * scale))
        image = image.resize((max_width, resized_height))

    thresholded = image.point(lambda px: 0 if px < 200 else 255, mode="1")
    width, height = thresholded.size
    width_bytes = (width + 7) // 8
    raster = bytearray()

    for y in range(height):
        for byte_index in range(width_bytes):
            value = 0
            for bit in range(8):
                x = byte_index * 8 + bit
                if x < width:
                    pixel_on = thresholded.getpixel((x, y)) == 0
                    if pixel_on:
                        value |= 1 << (7 - bit)
            raster.append(value)

    return esc_align("center") + esc_raster_image(bytes(raster), width_bytes, height) + esc_feed(1) + esc_align("left")


def payment_qr_block() -> bytes:
    qr_bytes = _load_qr_image_bytes()
    if not qr_bytes:
        return b""

    out = bytearray()
    out += encode_line(hr())
    out += center("Scan & Pay")
    out += qr_bytes
    out += center(QR_UPI_ID)
    return bytes(out)


def wrap_text(text: str, width: int):
    return textwrap.wrap(str(text or ""), width, break_on_hyphens=False) or [""]


def lr(left, right, width=CHARS_PER_LINE):
    left, right = str(left), str(right)
    if len(left) + len(right) + 1 > width:
        return left + " " + right
    return left + right.rjust(width - len(left))


def invoice_columns(number, name, nag, kg, rate, amount):
    # 37 printable cells plus five spaces on the 42-column roll.
    return f"{number:<2} {name:<8} {nag:>3} {kg:>7} {rate:>7} {amount:>10}"


def retail_item_lines(item, index):
    dressed = str(item.get("line_type") or "").upper() == "DRESSED"
    label = (item.get("item_name") or "") + (" (Dressed)" if dressed else "")
    nag = "" if dressed else integerish(item.get("nag"))
    kg, rate, amount = decimal3(item.get("weight")), money(item.get("rate")), money(item.get("amount"))
    row = invoice_columns(index, label, nag, kg, rate, amount)
    if len(row) <= CHARS_PER_LINE:
        return [row]
    # Use a full-width name instead of breaking words into eight-character chunks.
    name_lines = wrap_text(f"{index}. {label}", CHARS_PER_LINE)
    numbers = invoice_columns("", "", nag, kg, rate, amount)
    if len(numbers) <= CHARS_PER_LINE:
        return name_lines + [numbers]
    # Never truncate a high-value posting to make it fit.
    detail = (nag + " NAG  " if nag else "") + kg + " kg x " + rate
    return name_lines + [lr(detail, amount)]


def build_retail_bytes(payload: dict) -> bytes:
    shop = payload.get("shop") or {}
    bill = payload.get("bill") or {}
    items = bill.get("items") or []
    is_dressed_only = bool(items) and all(str(i.get("line_type") or "STANDARD").upper() == "DRESSED" for i in items)
    outstanding_amount = float(bill.get("outstanding_amount") or 0)
    running_balance = float(bill["running_balance"]) if bill.get("running_balance") is not None else outstanding_amount
    previous_balance = bill["old_balance"] if bill.get("old_balance") is not None else running_balance - outstanding_amount
    rule = encode_line("=" * CHARS_PER_LINE)
    out = bytearray(esc_init())
    out += center("TEST ONLY" if bill.get("bill_number") == "TEST" else "INVOICE")
    name = str(shop.get("name") or "Shop").upper()
    if name == "NP CHICKEN SHOP":
        name = "N P CHICKEN SHOP"
    out += esc_bold(True) + esc_double(True) + center(name) + esc_double(False) + esc_bold(False)
    if shop.get("address"):
        out += center(str(shop["address"]))
    if shop.get("phone"):
        out += esc_bold(True) + center(str(shop["phone"]).replace(" ", "")) + esc_bold(False)

    date = str(bill.get("date") or "")
    if len(date) == 10 and date[4] == "-":
        date = "-".join(reversed(date.split("-")))
    out += encode_line(f"Bill no       : {bill.get('bill_number') or ''}")
    out += encode_line(lr(f"Date          : {date}", f"Time : {bill.get('time') or ''}"))
    for label, value in [("Cashier", bill.get("cashier_name") or "admin"),
                         ("Customer Name", bill.get("customer_name") or "Walk-in"),
                         ("Phone", bill.get("customer_phone")), ("Customer Add", bill.get("customer_address"))]:
        if value:
            out += encode_line(f"{label:<14}: {value}")

    out += rule
    out += esc_bold(True) + encode_line(invoice_columns("SL", "ITEM", "NAG", "KGS", "RATE", "AMOUNT")) + esc_bold(False)
    out += rule
    for idx, item in enumerate(items, start=1):
        for line in retail_item_lines(item, idx):
            out += encode_line(line)

    out += encode_line(hr())
    nag = "" if is_dressed_only else f"  NAG: {integerish(bill.get('total_nag'))}"
    out += encode_line(lr(f"Items: {len(items)}{nag}", f"KGS: {decimal3(bill.get('total_weight'))}"))
    if float(bill.get("ice_amount") or 0) > 0:
        out += encode_line(lr("Items Total", money(bill.get("items_subtotal_amount", bill.get("total_amount")))))
        out += encode_line(lr("Ice Amount", money(bill.get("ice_amount"))))
    out += rule
    out += esc_bold(True) + esc_double(True)
    out += encode_line(lr("TOTAL", money(bill.get("total_amount")), CHARS_PER_LINE // 2))
    out += esc_double(False) + esc_bold(False) + rule
    if str(bill.get("payment_mode") or "Cash").strip().lower() != "cash":
        out += encode_line(lr(f"{bill.get('payment_mode') or 'Cash'} Payment", money(bill.get("paid_amount"))))
        out += encode_line(hr())
    out += encode_line(lr("Previous Balance", money(previous_balance)))
    out += esc_bold(True) + encode_line(lr("Outstanding balance", money(running_balance))) + esc_bold(False)
    if bill.get("notes"):
        out += encode_line(hr())
        for line in wrap_text(str(bill.get("notes")), CHARS_PER_LINE):
            out += encode_line(line)

    out += rule
    out += center("Thank You")
    out += center("Visit Again")
    out += payment_qr_block()
    out += esc_feed(4)
    out += esc_cut()
    return bytes(out)


def build_payment_receipt_bytes(payload: dict) -> bytes:
    shop = payload.get("shop") or {}
    receipt = payload.get("receipt") or {}
    direction = str(receipt.get("direction") or "RECEIVED").upper()
    title = "Payment Voucher" if direction == "PAID" else "Payment Receipt"
    amount_label = "Amount Paid" if direction == "PAID" else "Amount Received"

    out = bytearray()
    out += esc_init()
    out += center(title)
    out += esc_bold(True) + esc_double(True) + center(str(shop.get("name") or "Shop")) + esc_double(False) + esc_bold(False)
    for line in [shop.get("proprietor"), shop.get("address"), f"Mob. {shop.get('phone') or ''}"]:
        if line:
            out += center(str(line))
    out += encode_line(hr())
    out += encode_line(lr("Receipt no", str(receipt.get("receipt_number") or "")))
    out += encode_line(lr("Date", str(receipt.get("date") or "")))
    out += encode_line(lr("Time", str(receipt.get("time") or "")))
    out += encode_line(lr("Handled by", str(receipt.get("cashier_name") or "admin")))
    if receipt.get("party_name"):
        out += encode_line("")
        out += encode_line(f"Party  : {receipt.get('party_name')}")
    if receipt.get("party_phone"):
        out += encode_line(f"Phone  : {receipt.get('party_phone')}")
    if receipt.get("party_address"):
        out += encode_line(f"Address: {receipt.get('party_address')}")
    out += encode_line(hr())
    out += encode_line(lr("Direction", direction))
    out += encode_line(lr("Mode", str(receipt.get("payment_mode") or "Cash")))
    out += esc_bold(True) + encode_line(lr(amount_label, money(receipt.get("amount")))) + esc_bold(False)
    if receipt.get("old_balance") is not None:
        out += encode_line(lr("Old Balance", money(receipt["old_balance"])))
    out += encode_line(lr("Balance After", money(receipt.get("balance_after"))))
    if receipt.get("notes"):
        out += encode_line(hr())
        for line in wrap_text(str(receipt.get("notes")), CHARS_PER_LINE):
            out += encode_line(line)
    out += encode_line(hr())
    out += center("Thank You")
    out += center("Visit Again")
    out += esc_feed(4)
    out += esc_cut()
    return bytes(out)


def print_raw(raw_bytes: bytes, printer_name: str | None = None):
    try:
        import win32print  # type: ignore
    except Exception as exc:
        raise RuntimeError("pywin32 is not installed. Install it with: pip install pywin32") from exc

    target_printer = printer_name or win32print.GetDefaultPrinter()
    if not target_printer:
        raise RuntimeError("No default printer configured")

    handle = win32print.OpenPrinter(target_printer)
    try:
        win32print.StartDocPrinter(handle, 1, ("KNP Signature Receipt", None, "RAW"))
        try:
            win32print.StartPagePrinter(handle)
            if win32print.WritePrinter(handle, raw_bytes) != len(raw_bytes):
                raise IOError("Incomplete spooler write")
            win32print.EndPagePrinter(handle)
            win32print.EndDocPrinter(handle)
        except Exception:
            win32print.AbortPrinter(handle)
            raise
    finally:
        win32print.ClosePrinter(handle)
    return target_printer


ORIGIN = "https://frontend-stockpilot.onrender.com"
PRINT_LOCK = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, format: str, *args):
        return

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", ORIGIN)
        if self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.wfile.flush()

    def do_OPTIONS(self):
        try:
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()
        except Exception:
            return

    def do_GET(self):
        try:
            if self.path == "/health":
                return self._json(200, {"status": "ok", "bridge": "KNP-thermal-2", "qr": bool(_load_qr_image_bytes())})
            if self.path == "/printers":
                import win32print  # type: ignore
                flags = win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS
                printers = [entry[2] for entry in win32print.EnumPrinters(flags)]
                default_printer = win32print.GetDefaultPrinter()
                return self._json(200, {"default_printer": default_printer, "printers": printers})
            return self._json(404, {"error": "Not found"})
        except Exception as exc:
            try:
                return self._json(500, {"error": str(exc)})
            except Exception:
                return

    def do_POST(self):
        if self.headers.get("Origin") not in (None, ORIGIN):
            return self._json(403, {"error": "Unexpected origin"})
        if self.headers.get_content_type() != "application/json":
            return self._json(415, {"error": "Expected JSON"})
        try:
            content_length = int(self.headers.get("Content-Length", "0") or 0)
            if not 0 < content_length <= 1048576:
                raise ValueError("Invalid payload size")
            raw_body = self.rfile.read(content_length) if content_length else b"{}"
            payload = json.loads(raw_body.decode("utf-8"))
        except Exception:
            return self._json(400, {"error": "Invalid JSON"})

        try:
            if not isinstance(payload, dict) or payload.get("printer_name"):
                raise ValueError("Use the configured Windows printer")
            if self.path == "/print/retail" and not (payload.get("bill") or {}).get("items"):
                raise ValueError("Missing items")
            if self.path == "/print/payment-receipt" and not (payload.get("receipt") or {}).get("amount"):
                raise ValueError("Missing amount")
        except (AttributeError, ValueError) as exc:
            return self._json(400, {"error": str(exc)})

        try:
            if self.path == "/print/retail":
                raw_bytes = build_retail_bytes(payload)
            elif self.path == "/print/payment-receipt":
                raw_bytes = build_payment_receipt_bytes(payload)
            else:
                return self._json(404, {"error": "Not found"})

            with PRINT_LOCK:
                used_printer = print_raw(raw_bytes)
            return self._json(200, {"status": "printed", "printer": used_printer})
        except Exception as exc:
            try:
                return self._json(500, {"error": str(exc)})
            except Exception:
                return


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    if sys.stdout:
        print(f"KNP Signature print bridge running on http://{HOST}:{PORT}")
    server.serve_forever()
