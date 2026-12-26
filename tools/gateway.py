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
import contextlib
import json
import logging
import re
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import NamedTuple
from urllib.parse import parse_qs, urlsplit

import httpx
import uvicorn
import websockets
from gateway_auth import (
    SESSION_SECONDS,
    LoginLockout,
    cookie_valid,
    gateway_dir,
    load_auth,
    make_cookie,
    password_matches,
    set_password,
)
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

logger = logging.getLogger(__name__)

APP_START_SECONDS = 20  # do not start the same dashboard again within this time
# Their pages ask for /api/... at the root, which is the Jarvis server here.
APP_ROOT_PATHS = re.compile(rb"""(["'`(])/(?=api/|vendor/|favicon\.ico)""")
REWRITTEN_TYPES = re.compile(r"text/(html|css|javascript)|application/javascript")
COOKIE = "jarvis_gw"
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


# ---------------------------------------------------------------------------- login
lockout = LoginLockout()


def authed(request: HTTPConnection) -> bool:
    return cookie_valid(load_auth(), request.cookies.get(COOKIE, ""))


PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>J.A.R.V.I.S.</title><style>
body{margin:0;background:#050b12;color:#19d3ff;font-family:Consolas,monospace;display:flex;
align-items:center;justify-content:center;min-height:100vh}
form{border:1px solid #19d3ff55;padding:28px;width:min(86vw,320px);background:#0a1620}
h1{font-size:18px;letter-spacing:6px;margin:0 0 18px;text-align:center}
input{width:100%;box-sizing:border-box;padding:12px;background:#050b12;color:#19d3ff;
border:1px solid #19d3ff55;font-size:16px;margin-bottom:12px}
button{width:100%;padding:12px;background:#19d3ff22;color:#19d3ff;
border:1px solid #19d3ff;font-size:16px;letter-spacing:3px}
p{color:#ff9a3d;font-size:13px;text-align:center;margin:0 0 12px}
</style></head><body><form method="post" action="">
<h1>J.A.R.V.I.S.</h1>%MSG%
<input type="password" name="pw" placeholder="password" autofocus
 autocomplete="current-password">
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
    if from_other_website(request):
        return refused_elsewhere()
    if lockout.locked_out(ip):
        return login_page("Too many tries. Wait 5 minutes.", 429)
    form = parse_qs((await request.body()).decode("utf-8", "ignore"))
    auth = load_auth()
    if auth is None or not password_matches(auth, (form.get("pw") or [""])[0]):
        lockout.record_failure(ip)
        return login_page("Wrong password.", 401)
    lockout.record_success(ip)
    wanted = request.query_params.get("next", "")
    # Back to the dashboard that asked, never to another site.
    dashboard = dashboards.find(wanted)
    resp = RedirectResponse(
        f"/{dashboard.name}/" if dashboard else "/hud.html", status_code=303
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
    if from_other_website(request):
        return refused_elsewhere()
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(COOKIE, path="/")
    return resp


# -------------------------------------------------------------------- local dashboards
class Dashboard(NamedTuple):
    """A local web app of apps.json, shown under /<name>/."""

    name: str
    port: int


class Dashboards:
    """The dashboards of apps.json, and when each was last asked to start (the helper
    starts one with /<name>?phone=1).

    apps.json is read on every call: the helper writes it while the gateway runs.
    """

    def __init__(self) -> None:
        self._started_at: dict[str, float] = {}
        self._reported = ""  # last apps.json error, logged once and not per request

    def _report(self, error: Exception) -> None:
        if str(error) != self._reported:
            self._reported = str(error)
            logger.warning("apps.json cannot be used: %s", error)

    def find(self, path: str) -> Dashboard | None:
        """The dashboard this path belongs to."""
        _before, _slash, rest = path.partition("/")
        name = rest.partition("/")[0]
        if not re.fullmatch(r"[a-z0-9-]+", name):
            return None
        try:
            apps = json.loads((gateway_dir() / "apps.json").read_text("utf-8"))
            return Dashboard(name, int(apps[name])) if name in apps else None
        except FileNotFoundError:  # no dashboards on this PC
            return None
        except (OSError, ValueError, TypeError) as exc:
            self._report(exc)
            return None

    async def start(self, client: httpx.AsyncClient, name: str) -> None:
        """Ask the helper to start a dashboard that does not run yet."""
        now = time.time()
        if now - self._started_at.get(name, 0.0) < APP_START_SECONDS:
            return
        self._started_at[name] = now
        try:
            await client.get(
                f"{HELPER_URL}/{name}?phone=1", headers=LOCAL_SERVICES["helper"].headers
            )
        except httpx.HTTPError as exc:  # the waiting page keeps trying
            logger.warning("helper did not start %s: %s", name, type(exc).__name__)


dashboards = Dashboards()


def waiting_page(name: str) -> HTMLResponse:
    return HTMLResponse(
        '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<body style="margin:0;background:#02060b;color:#19d3ff;font:18px monospace;'
        'display:flex;align-items:center;justify-content:center;min-height:100vh">'
        f"STARTING {name.upper()}...",
        status_code=503,
    )


# ----------------------------------------------------------------------- forwarding
class Backend(NamedTuple):
    """Where a request goes, and the headers that service must see."""

    url: str
    path: str
    headers: dict[str, str]


class LocalService(NamedTuple):
    url: str
    headers: dict[str, str]


# First part of the path -> the service; that part is removed before forwarding.
LOCAL_SERVICES = {
    "helper": LocalService(HELPER_URL, {"host": "127.0.0.1:8765", "origin": VITE_URL}),
    "wake": LocalService(WAKE_URL, {"host": "127.0.0.1:8766"}),
    "voice": LocalService(VOICE_URL, {"host": "127.0.0.1:8767", "origin": VITE_URL}),
}


def backend_for(path: str) -> Backend:
    first, slash, rest = path.removeprefix("/").partition("/")
    service = LOCAL_SERVICES.get(first)
    if service and (slash or first != "voice"):  # plain /voice belongs to the HUD
        return Backend(service.url, "/" + rest, service.headers)
    if path.startswith("/v1") or path == "/health" or path.startswith("/api/"):
        return Backend(SERVER_URL, path, {"host": "localhost:8000"})
    dashboard = dashboards.find(path)
    if dashboard:
        own = f"127.0.0.1:{dashboard.port}"
        return Backend(
            f"http://{own}",
            path[len(dashboard.name) + 1 :] or "/",
            {"host": own, "origin": f"http://{own}", "accept-encoding": "identity"},
        )
    return Backend(VITE_URL, path, {"host": "localhost:5173"})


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


def is_public(request: Request) -> bool:
    return request.method in ("GET", "HEAD") and request.url.path in PUBLIC_PATHS


def wants_page(request: Request) -> bool:
    """True when a person opens a page (and not a script asking for data)."""
    accept = request.headers.get("accept", "")
    return request.method == "GET" and "text/html" in accept


def own_page(conn: HTTPConnection) -> bool:
    """True when the Origin header names this gateway."""
    return urlsplit(conn.headers.get("origin", "")).netloc == conn.headers.get("host")


def from_other_website(request: Request) -> bool:
    """True when the browser says that a page of another website sent this request.

    Scripts on the phone (widget, Shortcuts) send neither header and are let through.
    """
    site = request.headers.get("sec-fetch-site", "")
    if site in ("same-origin", "none"):  # none: typed, bookmark or Home Screen
        return False
    return site == "cross-site" or (
        "origin" in request.headers and not own_page(request)
    )


def refused_elsewhere() -> Response:
    return Response("refused: sent by another website", status_code=403)


def only_opens_page(request: Request, path: str, dashboard: Dashboard | None) -> bool:
    """True for opening a page of the HUD or a dashboard. The other addresses answer
    data or do something: a link on another website must not switch the lights."""
    if not wants_page(request):
        return False
    url = backend_for(path).url
    if url == SERVER_URL or url in {service.url for service in LOCAL_SERVICES.values()}:
        return False
    return not (dashboard and "/api/" in path)


def ask_for_login(request: Request, dashboard: Dashboard | None) -> Response:
    if not wants_page(request):
        return Response("login required", status_code=401)
    back = f"?next=/{dashboard.name}/" if dashboard else ""
    return RedirectResponse("/login" + back, status_code=303)


async def forward(request: Request, path: str) -> httpx.Response:
    """Send the request to its backend; the answer's body is still to be read."""
    backend = backend_for(path)
    query = "?" + request.url.query if request.url.query else ""
    client: httpx.AsyncClient = request.app.state.client
    return await client.send(
        client.build_request(
            request.method,
            backend.url + backend.path + query,
            headers=forwarded_headers(dict(request.headers), backend.headers),
            content=None if request.method in ("GET", "HEAD") else request.stream(),
        ),
        stream=True,
    )


async def relay(reply: httpx.Response, dashboard: Dashboard | None) -> Response:
    """The backend's answer for the browser. Text of a dashboard is rewritten, so that
    its /api/... addresses stay under /<name>/."""
    headers = {
        k: v for k, v in reply.headers.items() if k.lower() not in HOP_BY_HOP_HEADERS
    }
    headers["x-content-type-options"] = "nosniff"
    headers["referrer-policy"] = "no-referrer"
    if dashboard and REWRITTEN_TYPES.match(headers.get("content-type", "")):
        text = await reply.aread()
        headers.pop("content-length", None)
        return Response(
            APP_ROOT_PATHS.sub(rb"\1/" + dashboard.name.encode() + b"/", text),
            status_code=reply.status_code,
            headers=headers,
        )
    return StreamingResponse(
        reply.aiter_raw(),
        status_code=reply.status_code,
        headers=headers,
        background=BackgroundTask(reply.aclose),
    )


async def proxy(request: Request) -> Response:
    path = request.url.path
    if path.startswith("/apple-touch-icon"):
        path = "/jarvis-icon-180.png"
    dashboard = dashboards.find(path)
    if not is_public(request):
        if not authed(request):
            return ask_for_login(request, dashboard)
        opens_page = only_opens_page(request, path, dashboard)
        if from_other_website(request) and not opens_page:
            return refused_elsewhere()
    if dashboard and path == f"/{dashboard.name}":
        return RedirectResponse(path + "/", status_code=303)
    try:
        reply = await forward(request, path)
    except httpx.HTTPError as e:
        if dashboard and wants_page(request):
            await dashboards.start(request.app.state.client, dashboard.name)
            return waiting_page(dashboard.name)
        return Response("backend not reachable: " + type(e).__name__, status_code=502)
    return await relay(reply, dashboard)


async def voice_socket(ws: WebSocket) -> None:
    """Relay between the phone page and the live voice engine."""
    # A browser may send the cookie with another site's WebSocket.
    if not authed(ws) or not own_page(ws):
        await ws.close(1008)
        return
    try:
        engine = await websockets.connect(
            VOICE_WS, origin=VITE_URL, open_timeout=15, proxy=None
        )
    except (OSError, TimeoutError, websockets.WebSocketException) as exc:
        logger.debug("voice engine not reachable: %s", exc)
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
        # Closing raises when the phone is already gone.
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):
            await ws.close()


@contextlib.asynccontextmanager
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
        # POST: a link or image cannot log you out
        Route("/logout", logout, methods=["POST"]),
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
            "ssl_certfile": str(gateway_dir() / "cert.pem"),
            "ssl_keyfile": str(gateway_dir() / "key.pem"),
        }
    )
    missing = [p for p in tls.values() if not Path(p).is_file()]
    if missing:  # uvicorn would fail and be restarted again and again
        print(
            "Certificate missing: "
            + ", ".join(missing)
            + ". Run tools\\setup-remote-access.ps1 once.",
            file=sys.stderr,
        )
        return 2
    uvicorn.run(app, host="0.0.0.0", port=args.port, log_level="warning", **tls)  # nosec B104 - LAN access is the point
    return 0


if __name__ == "__main__":
    sys.exit(main())
