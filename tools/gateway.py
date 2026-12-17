"""Local HTTPS + password gateway for the Jarvis HUD (local version only).

Listens on 0.0.0.0:8443 (HTTPS, mkcert certificate) and forwards, after a
password login, to the services that stay on 127.0.0.1:
  /helper/*  -> helper   127.0.0.1:8765  (path prefix removed)
  /wake      -> wake     127.0.0.1:8766
  /voice/*   -> live voice engine 127.0.0.1:8767 (optional; path prefix removed);
                /voice/phone is a WebSocket: the phone's microphone and the live voice
  /v1 /health /api -> Jarvis server 8000
  /<name>/*  -> a local dashboard listed in apps.json {"name": port} (optional)
  everything else  -> Vite 5173 (page and hud.html)
The gateway is the trust boundary: it sets the Host / Origin headers the helper
expects. Set the password with:  python tools\\gateway.py --set-password
Files (never share them): %USERPROFILE%\\.openjarvis\\gateway\\{cert,key}.pem, auth.json
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TypedDict
from urllib.parse import parse_qs, urlsplit

import httpx
import uvicorn
import websockets
from helper_http import HELPER_URL  # tools\\helper_http.py (stdlib only)
from starlette.applications import Starlette
from starlette.background import BackgroundTask
from starlette.requests import HTTPConnection, Request
from starlette.responses import (
    HTMLResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

GATEWAY_DIR = Path(
    os.environ.get("JARVIS_GATEWAY_DIR") or (Path.home() / ".openjarvis" / "gateway")
)
AUTH_FILE = GATEWAY_DIR / "auth.json"
# Local dashboards shown under /<name>/. The helper starts one with /<name>?phone=1.
APPS_FILE = GATEWAY_DIR / "apps.json"
APP_START_SECONDS = 20  # do not start the same dashboard again within this time
# Their pages ask for /api/... at the root, which is the Jarvis server here.
APP_ROOT_PATHS = re.compile(rb"""(["'`(])/(?=api/|vendor/|favicon\.ico)""")
COOKIE = "jarvis_gw"
SECONDS_PER_DAY = 24 * 60 * 60
SESSION_SECONDS = 30 * SECONDS_PER_DAY  # a login lasts 30 days
PBKDF2_ITERATIONS = 200000
MIN_PASSWORD = 8  # shortest password --set-password accepts
# A user env var may lower it on one machine (home LAN only, your own risk).
try:
    MIN_PASSWORD = max(1, int(os.environ["JARVIS_GATEWAY_MIN_PASSWORD"]))
except (KeyError, ValueError):
    pass
MAX_TRIES = 5  # wrong passwords in a row before a lockout
LOCKOUT_SECONDS = 300
# The services behind the gateway (all on this PC only).
WAKE_URL = "http://127.0.0.1:8766"
VOICE_URL = "http://127.0.0.1:8767"
VOICE_WS = "ws://127.0.0.1:8767/phone"
SERVER_URL = "http://127.0.0.1:8000"
VITE_URL = "http://localhost:5173"  # also the HUD origin the helper trusts
# Headers that belong to one connection and must not be passed on by a proxy.
HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
}
# Home Screen icons and the web app manifest: the iPhone fetches them without a login.
PUBLIC_PATHS = {
    "/jarvis-icon-180.png",
    "/jarvis-icon-192.png",
    "/jarvis-icon-512.png",
    "/hud.webmanifest",
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
    "/favicon.ico",
}


class GatewayAuth(TypedDict):
    """auth.json: salt and hash of the password, secret that signs the cookies."""

    salt: str
    hash: str
    secret: str


# ------------------------------------------------------------------------- password
def load_auth() -> GatewayAuth | None:
    try:
        return json.loads(AUTH_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):  # no password set yet, or a damaged file
        return None


def hash_password(pw: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, PBKDF2_ITERATIONS)


def password_matches(auth: GatewayAuth | None, pw: str) -> bool:
    if not auth:
        return False
    return hmac.compare_digest(
        hash_password(pw, bytes.fromhex(auth["salt"])).hex(), auth["hash"]
    )


def new_auth(pw: str) -> GatewayAuth:
    """Salt, password hash and a fresh cookie secret (so old logins stop working)."""
    salt = os.urandom(16)
    return {
        "salt": salt.hex(),
        "hash": hash_password(pw, salt).hex(),
        "secret": secrets.token_hex(32),
    }


def _write_atomic(path: Path, text: str) -> None:
    """Write fully to a .tmp file, then swap it in: never a half-written file."""
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def set_password() -> int:
    p1 = getpass.getpass(
        "New gateway password (at least %d characters): " % MIN_PASSWORD
    )
    p2 = getpass.getpass("Repeat it: ")
    if p1 != p2:
        print("The two entries differ. Nothing saved.")
        return 1
    if len(p1) < MIN_PASSWORD:
        print("Too short (minimum %d). Nothing saved." % MIN_PASSWORD)
        return 1
    GATEWAY_DIR.mkdir(parents=True, exist_ok=True)
    _write_atomic(AUTH_FILE, json.dumps(new_auth(p1)))
    print("Password saved. All old logins are now invalid.")
    return 0


# ------------------------------------------------------------------- session cookie
def sign(secret: str, expires: object) -> str:
    return hmac.new(
        bytes.fromhex(secret), str(expires).encode(), hashlib.sha256
    ).hexdigest()


def make_cookie(auth: GatewayAuth) -> str:
    """Cookie "<expiry>.<signature>": only valid until expiry, with this secret."""
    expires = int(time.time()) + SESSION_SECONDS
    return f"{expires}.{sign(auth['secret'], expires)}"


def cookie_valid(auth: GatewayAuth | None, cookie: str) -> bool:
    if not auth or "." not in cookie:
        return False
    expires, signature = cookie.split(".", 1)
    try:
        if int(expires) < time.time():
            return False
    except ValueError:
        return False
    return hmac.compare_digest(signature, sign(auth["secret"], expires))


def authed(request: HTTPConnection) -> bool:
    return cookie_valid(load_auth(), request.cookies.get(COOKIE, ""))


# -------------------------------------------------------------------------- lockout
class LoginLockout:
    """Wrong passwords per address; MAX_TRIES in a row lock it for LOCKOUT_SECONDS.

    Only the gateway's one event loop uses it, so it needs no lock.
    """

    def __init__(self) -> None:
        self._tries: dict[str, int] = {}
        self._locked_until: dict[str, float] = {}

    def clear(self) -> None:
        self._tries.clear()
        self._locked_until.clear()

    def locked_out(self, ip: str) -> bool:
        return self._locked_until.get(ip, 0.0) > time.time()

    def record_failure(self, ip: str) -> None:
        tries = self._tries.get(ip, 0) + 1
        if tries >= MAX_TRIES:
            self._tries.pop(ip, None)
            self._locked_until[ip] = time.time() + LOCKOUT_SECONDS
        else:
            self._tries[ip] = tries

    def record_success(self, ip: str) -> None:
        self._tries.pop(ip, None)
        self._locked_until.pop(ip, None)


lockout = LoginLockout()
locked_out = lockout.locked_out
record_failure = lockout.record_failure
record_success = lockout.record_success


# ---------------------------------------------------------------------------- pages
PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>J.A.R.V.I.S.</title><style>
body{margin:0;background:#050b12;color:#19d3ff;font-family:Consolas,monospace;display:flex;
align-items:center;justify-content:center;min-height:100vh}
form{border:1px solid #19d3ff55;padding:28px;width:min(86vw,320px);background:#0a1620}
h1{font-size:18px;letter-spacing:6px;margin:0 0 18px;text-align:center}
input{width:100%;box-sizing:border-box;padding:12px;background:#050b12;color:#19d3ff;
border:1px solid #19d3ff55;font-size:16px;margin-bottom:12px}
button{width:100%;padding:12px;background:#19d3ff22;color:#19d3ff;border:1px solid #19d3ff;
font-size:16px;letter-spacing:3px}
p{color:#ff9a3d;font-size:13px;text-align:center;margin:0 0 12px}
</style></head><body><form method="post" action="">
<h1>J.A.R.V.I.S.</h1>%MSG%
<input type="password" name="pw" placeholder="password" autofocus autocomplete="current-password">
<button type="submit">ENTER</button></form></body></html>"""


def login_page(message: str = "", status: int = 200) -> HTMLResponse:
    return HTMLResponse(
        PAGE.replace("%MSG%", "<p>%s</p>" % message if message else ""),
        status_code=status,
    )


async def login(request: Request) -> Response:
    ip = request.client.host if request.client else "?"
    if request.method == "GET":
        return login_page()
    if locked_out(ip):
        return login_page("Too many tries. Wait 5 minutes.", 429)
    form = parse_qs((await request.body()).decode("utf-8", "ignore"))
    auth = load_auth()
    if not password_matches(auth, (form.get("pw") or [""])[0]):
        record_failure(ip)
        return login_page("Wrong password.", 401)
    record_success(ip)
    wanted = request.query_params.get("next", "")
    app_name = app_of(wanted)  # back to the dashboard that asked, never to another site
    resp = RedirectResponse(
        f"/{app_name[0]}/" if app_name else "/hud.html", status_code=303
    )
    resp.set_cookie(
        COOKIE,
        make_cookie(auth),
        max_age=SESSION_SECONDS,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )
    return resp


async def logout(request: Request) -> Response:
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(COOKIE, path="/")
    return resp


# ----------------------------------------------------------------------- forwarding
def app_of(path: str) -> tuple[str, int] | None:
    """(name, port) of the local dashboard this path belongs to."""
    try:
        apps = json.loads(APPS_FILE.read_text(encoding="utf-8"))
        name = path.split("/")[1]
        if re.fullmatch(r"[a-z0-9-]+", name) and name in apps:
            return name, int(apps[name])
    except (OSError, ValueError, TypeError, IndexError):
        pass
    return None


_app_started: dict[str, float] = {}


async def start_app(client: httpx.AsyncClient, name: str) -> None:
    """Ask the helper to start a dashboard that does not run yet."""
    now = time.time()
    if now - _app_started.get(name, 0.0) < APP_START_SECONDS:
        return
    _app_started[name] = now
    try:
        await client.get(
            f"{HELPER_URL}/{name}?phone=1",
            headers={"host": "127.0.0.1:8765", "origin": VITE_URL},
        )
    except httpx.HTTPError:
        pass  # the waiting page keeps trying


def waiting_page(name: str) -> HTMLResponse:
    return HTMLResponse(
        '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<body style="margin:0;background:#02060b;color:#19d3ff;font:18px monospace;'
        'display:flex;align-items:center;justify-content:center;min-height:100vh">'
        f"STARTING {name.upper()}...",
        status_code=503,
    )


def backend_for(path: str) -> tuple[str, str, dict[str, str]]:
    """(backend base url, path at the backend, headers the backend must see)."""
    if path == "/helper" or path.startswith("/helper/"):
        return (
            HELPER_URL,
            path[len("/helper") :] or "/",
            {"host": "127.0.0.1:8765", "origin": VITE_URL},
        )
    if path == "/wake" or path.startswith("/wake/"):
        return (
            WAKE_URL,
            path[len("/wake") :] or "/",
            {"host": "127.0.0.1:8766"},
        )
    if path.startswith("/voice/"):
        return (
            VOICE_URL,
            path[len("/voice") :],
            {"host": "127.0.0.1:8767", "origin": VITE_URL},
        )
    if path.startswith("/v1") or path == "/health" or path.startswith("/api/"):
        return SERVER_URL, path, {"host": "localhost:8000"}
    app_name = app_of(path)
    if app_name:
        name, port = app_name
        own = f"127.0.0.1:{port}"
        return (
            f"http://{own}",
            path[len(name) + 1 :] or "/",
            {"host": own, "origin": f"http://{own}", "accept-encoding": "identity"},
        )
    return VITE_URL, path, {"host": "localhost:5173"}


def forwarded_headers(
    incoming: dict[str, str], forced: dict[str, str]
) -> dict[str, str]:
    """Backend headers: no hop-by-hop headers, login cookie or browser origin."""
    hdrs = {
        k: v
        for k, v in incoming.items()
        if k not in HOP_BY_HOP_HEADERS and k not in ("cookie", "origin", "referer")
    }
    hdrs.update(forced)
    return hdrs


async def proxy(request: Request) -> Response:
    public = request.method in ("GET", "HEAD") and request.url.path in PUBLIC_PATHS
    path = (
        "/jarvis-icon-180.png"
        if request.url.path.startswith("/apple-touch-icon")
        else request.url.path
    )
    app_name = app_of(path)
    wants_page = request.method == "GET" and "text/html" in request.headers.get(
        "accept", ""
    )
    if not public and not authed(request):
        if wants_page:
            back = f"?next=/{app_name[0]}/" if app_name else ""
            return RedirectResponse("/login" + back, status_code=303)
        return Response("login required", status_code=401)
    if app_name and path == f"/{app_name[0]}":
        return RedirectResponse(path + "/", status_code=303)
    base, backend_path, forced = backend_for(path)
    url = base + backend_path + (("?" + request.url.query) if request.url.query else "")
    body = None if request.method in ("GET", "HEAD") else request.stream()
    client: httpx.AsyncClient = request.app.state.client
    try:
        req = client.build_request(
            request.method,
            url,
            headers=forwarded_headers(dict(request.headers), forced),
            content=body,
        )
        r = await client.send(req, stream=True)
    except httpx.HTTPError as e:
        if app_name and wants_page:
            await start_app(client, app_name[0])
            return waiting_page(app_name[0])
        return Response("backend not reachable: " + type(e).__name__, status_code=502)
    out = {k: v for k, v in r.headers.items() if k.lower() not in HOP_BY_HOP_HEADERS}
    out["x-content-type-options"] = "nosniff"
    out["referrer-policy"] = "no-referrer"
    if app_name and re.match(
        r"text/(html|css|javascript)|application/javascript", out.get("content-type", "")
    ):
        text = await r.aread()
        out.pop("content-length", None)
        return Response(
            APP_ROOT_PATHS.sub(rb"\1/" + app_name[0].encode() + b"/", text),
            status_code=r.status_code,
            headers=out,
        )
    return StreamingResponse(
        r.aiter_raw(),
        status_code=r.status_code,
        headers=out,
        background=BackgroundTask(r.aclose),
    )


def same_origin(conn: HTTPConnection) -> bool:
    """A browser may send the cookie with another site's WebSocket: only our own page may open one."""
    return urlsplit(conn.headers.get("origin", "")).netloc == conn.headers.get("host")


async def voice_socket(ws: WebSocket) -> None:
    """Relay between the phone page and the live voice engine."""
    if not authed(ws) or not same_origin(ws):
        await ws.close(1008)
        return
    try:
        engine = await websockets.connect(
            VOICE_WS, origin=VITE_URL, open_timeout=15, proxy=None
        )
    except (OSError, TimeoutError, websockets.WebSocketException):
        await ws.close(1013)  # engine off or still loading: the page tries again
        return

    async def from_phone() -> None:
        while (m := await ws.receive())["type"] != "websocket.disconnect":
            await engine.send(m["text"] if m.get("text") is not None else m["bytes"])

    async def from_engine() -> None:
        async for m in engine:
            await (ws.send_text(m) if isinstance(m, str) else ws.send_bytes(m))

    tasks: list[asyncio.Task[None]] = []
    try:
        await ws.accept()
        tasks = [asyncio.create_task(c) for c in (from_phone(), from_engine())]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await engine.close()
        try:
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):  # the phone is already gone
            pass


@asynccontextmanager
async def lifespan(app: Starlette) -> AsyncIterator[None]:
    """One shared HTTP client for all forwarded requests, closed on shutdown."""
    app.state.client = httpx.AsyncClient(
        timeout=httpx.Timeout(900.0, connect=5.0),  # long answers from the model
        limits=httpx.Limits(max_connections=100),
    )
    yield
    await app.state.client.aclose()


app = Starlette(
    routes=[
        Route("/login", login, methods=["GET", "POST"]),
        Route("/logout", logout, methods=["POST"]),  # POST: a link or image cannot log you out
        WebSocketRoute("/voice/phone", voice_socket),
        Route(
            "/{path:path}",
            proxy,
            methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"],
        ),
    ],
    lifespan=lifespan,
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--set-password", action="store_true")
    ap.add_argument("--port", type=int, default=8443)
    ap.add_argument("--no-tls", action="store_true", help="test only")
    args = ap.parse_args()
    if args.set_password:
        return set_password()
    if not load_auth():
        print("No password set. Run:  python tools\\gateway.py --set-password")
        return 1
    tls = (
        {}
        if args.no_tls
        else {
            "ssl_certfile": str(GATEWAY_DIR / "cert.pem"),
            "ssl_keyfile": str(GATEWAY_DIR / "key.pem"),
        }
    )
    missing = [p for p in tls.values() if not Path(p).is_file()]
    if missing:  # was an endless restart loop in the Services tab
        print(
            "Certificate missing: " + ", ".join(missing)
            + ". Run tools\\setup-remote-access.ps1 once.",
            file=sys.stderr,
        )
        return 2
    uvicorn.run(app, host="0.0.0.0", port=args.port, log_level="warning", **tls)  # nosec B104 - LAN access is the point
    return 0


if __name__ == "__main__":
    sys.exit(main())
