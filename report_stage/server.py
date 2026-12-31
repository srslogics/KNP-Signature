"""Loopback-only staging harness. No live KNP endpoints or credentials."""
import os
import re
import secrets
import socket
import sys
from pathlib import Path

PG = Path.home() / ".knp-phase0"
STATE = Path.home() / ".knp-reports"
UI = Path(__file__).resolve().parents[1] / "frontend"
URL = f"postgresql+psycopg://stageapp@/knp_stage?host={PG}&port=55439&options=-csearch_path%3Dreport_stage"
HOST = "127.0.0.1:18766"


def guard():
    if (os.getenv("DATABASE_URL") or os.getenv("KNP_CLEAN") != "1"
            or os.getenv("PYTHON_DOTENV_DISABLED") != "1" or Path(".env").exists()
            or STATE.is_symlink() or STATE.stat().st_mode & 0o077):
        raise SystemExit("Refusing unsafe staging configuration")

    def local_only(event, args):
        if event == "socket.connect" and args[0].family != socket.AF_UNIX:
            raise PermissionError("Staging backend outbound networking disabled")

    sys.addaudithook(local_only)
    import psycopg
    with psycopg.connect(host=str(PG), port=55439, user="stageapp", dbname="knp_stage",
                         connect_timeout=3) as conn:
        conn.read_only = True
        identity = conn.execute("""select current_database(),current_user,
          current_setting('cluster_name'),current_setting('listen_addresses'),
          inet_server_addr(),current_setting('transaction_read_only')""").fetchone()
        if identity != ("knp_stage", "stageapp", "knp_phase0", "", None, "on"):
            raise SystemExit("Staging database identity mismatch")
        conn.rollback()
        conn.read_only=False
        conn.execute("CREATE SCHEMA IF NOT EXISTS report_stage")
    os.environ["DATABASE_URL"] = URL


def seed(k):
    import json
    access = STATE / "access.json"
    if not access.exists():
        with access.open("x") as f:
            json.dump({name: secrets.token_urlsafe(15) for name in ("demoowner", "demostaff")}, f, indent=2)
    with k.SessionLocal() as db:
        if db.query(k.models.User).count():
            return
        a = k.get_default_outlet(db)
        a.name = "TEST • North"
        b = k.models.Outlet(name="TEST • South", code="SOUTH")
        db.add(b)
        db.flush()
        for name, password in json.loads(access.read_text()).items():
            owner = name == "demoowner"
            user = k.models.User(username=name, display_name="TEST " + name,
                                 password_hash=k.hash_password(password), role="OWNER" if owner else "STAFF")
            db.add(user)
            db.flush()
            for outlet in ([a,b] if owner else [a]):
                db.add(k.models.UserOutletAccess(user_id=user.id, outlet_id=outlet.id))
        db.commit()


def frontend():
    files = {}
    for folder in ["js","css","assets"]:
        for p in (UI / folder).iterdir():
            if p.suffix in (".css",".js",".png") and "payment-qr" not in p.name:
                files[str(p.relative_to(UI))] = p.read_bytes()
    libs = {"charts.js":"chart.js/dist/chart.umd.min.js", "capture.js":"html2canvas/dist/html2canvas.min.js",
            "icons.js":"lucide/dist/umd/lucide.min.js"}
    for name, src in libs.items():
        files[name] = (PG / "node_modules" / src).read_bytes()
    html = (UI / "index.html").read_text()
    html = re.sub(r'^.*(?:preconnect|fonts.googleapis|rel="manifest").*$', '', html, flags=re.M)
    html = re.sub(r'<script>\s*if \("serviceWorker".*?</script>', '', html, flags=re.S)
    html = html.replace("https://cdn.jsdelivr.net/npm/chart.js","/charts.js").replace(
        "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js","/capture.js").replace(
        "https://unpkg.com/lucide@latest","/icons.js")
    html = html.replace("<title>", "<title>TEST • ").replace("<body>", """<body>
    <div style="position:fixed;bottom:0;left:0;background:#9c2700;color:white;z-index:2147483647;padding:5px 14px;font:bold 13px system-ui;pointer-events:none">STAGING • TEST DATA ONLY • PRINT SIMULATED</div>
    <script>window.print=()=>alert('Test only. No paper will print.');</script>""")
    files["index.html"] = html.encode()
    api = files["js/api.js"].decode()
    files["js/api.js"] = ('const BASE_URL = "/api";\n' + api[api.index("let activeRequests"):]).encode()
    retail = files["js/retail.js"].decode()
    retail = """const RETAIL_SHOP_PROFILE = {name:'TEST SHOP', proprietor:'Test', address:'Staging', phone:''};
const RETAIL_PAYMENT_QR_VIEW = {label:'No payment', imageSrc:'/assets/knp-icon-192.png', upiId:'TEST ONLY'};
const LOCAL_PRINT_BRIDGE_URL = '/simulate';
""" + retail[retail.index("let retailItemSuggestTimer"):]
    retail = 'const RETAIL_PENDING_STORAGE_KEY="knp.test.pending"; const RETAIL_BILL_HISTORY_PAGE_SIZE=30;\n' + retail
    files['js/retail.js'] = retail.encode()
    for name, body in list(files.items()):
        if name.startswith("js/") or name=="index.html":
            body = re.sub(rb'https://(?:wa.me|web.whatsapp.com)/',b'/sharing-disabled/',body)
            body = body.replace(b'window.print();',b'void 0;')
            if any(v in body for v in (b'onrender.com',b'9876',b'@okicici',b'payment-qr.png',b'serviceWorker.register')):
                raise RuntimeError("Unsafe staging asset " + name)
            files[name] = body.replace(b"navigator.share(",b"window.disabledShare(").replace(b"navigator.clipboard.write(",b"window.disabledClipboard(")
    return files


def create():
    guard()
    import mimetypes
    from fastapi import FastAPI, Request, Response
    from app.db import engine
    from sqlalchemy.engine import make_url
    if engine.url != make_url(URL):
        raise SystemExit("Unexpected engine target before schema setup")
    with engine.connect() as c:
        if c.exec_driver_sql("SELECT current_schema()").scalar()!="report_stage": raise RuntimeError("Unsafe schema")
    from app import main as k
    seed(k)
    with k.SessionLocal() as db:
        if not db.query(k.models.RetailBill).count():
            for code,name,kg in [("MAIN","Test Raj",2),("MAIN","Test Raju",5),("MAIN","राजू",3),("SOUTH","Other Customer",4)]:
                shop=db.query(k.models.Outlet).filter_by(code=code).one()
                result=k.create_retail_bill(dict(date=str(k.ledger_today()),customer_name=name,
                    customer_phone="9000000000",payment_mode="Credit",paid_amount=0,
                    items=[dict(item_name="BB",nag=1,weight=kg,rate=160)]),db,shop)
                if not result.get("verified"): raise RuntimeError("Seed failed")
    files = frontend()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def restrict(request: Request, call_next):
        if request.headers.get("host") != HOST or request.headers.get("origin", "http://"+HOST) != "http://"+HOST:
            return Response(status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = ("default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; "
            "script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; "
            "worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
        return response

    async def api(scope, receive, send):
        # KNP auth middleware matches the original, unprefixed URL path.
        path = scope["path"][4:]
        await k.app(dict(scope, path=path, raw_path=scope["raw_path"][4:], root_path=""), receive, send)

    app.mount("/api", api)

    @app.post("/simulate/print/{kind}")
    def simulate(kind: str):
        return {"status":"printed","printer":"STAGING simulator • no paper"}

    @app.get("/{name:path}")
    def serve(name: str):
        name = name or "index.html"
        if name not in files:
            return Response(status_code=404)
        return Response(files[name], media_type=mimetypes.guess_type(name)[0])
    return app


if __name__ == "__main__":
    import uvicorn
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(("127.0.0.1",18766))
    app = create()
    (STATE / "api.pid").write_text(str(os.getpid()))
    uvicorn.run(app, host="127.0.0.1", port=18766, access_log=False, proxy_headers=False)
