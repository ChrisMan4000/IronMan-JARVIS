"""Remote-access gateway: login, public paths, other websites, routing."""

from __future__ import annotations

import asyncio
import json

import helper_http
import httpx
import pytest
import wake_service

pytest.importorskip("starlette")
pytest.importorskip("uvicorn")
import gateway  # noqa: E402
import gateway_auth  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402

PASSWORD = "correct horse"


@pytest.fixture
def gw(tmp_path, monkeypatch):
    monkeypatch.setenv("JARVIS_GATEWAY_DIR", str(tmp_path))
    monkeypatch.setattr(gateway_auth, "PBKDF2_ITERATIONS", 1000)  # keep the tests fast
    gateway_auth.auth_file().write_text(json.dumps(gateway_auth.new_auth(PASSWORD)))
    gateway.lockout.clear()
    with TestClient(gateway.app, base_url="https://testserver") as client:
        yield client


def test_login_flow(gw):
    assert gw.get("/login").status_code == 200
    wrong = gw.post("/login", data={"pw": "nope"}, follow_redirects=False)
    assert wrong.status_code == 401 and "Wrong password." in wrong.text
    ok = gw.post("/login", data={"pw": PASSWORD}, follow_redirects=False)
    assert ok.status_code == 303 and ok.headers["location"] == "/hud.html"
    assert gateway.COOKIE in ok.cookies


def test_logout_ends_the_session(gw):
    own = {"origin": "https://testserver"}
    gw.post("/login", data={"pw": PASSWORD}, follow_redirects=False)
    gw.get("/logout", follow_redirects=False)  # a link does not log anybody out
    assert gateway.COOKIE in gw.cookies
    out = gw.post("/logout", headers=own, follow_redirects=False)
    assert out.status_code == 303 and gateway.COOKIE not in gw.cookies
    assert gw.get("/helper/").status_code == 401


def test_the_services_trust_what_the_gateway_sends():
    """Origins, hosts and ports are written down in several places."""
    assert gateway.VITE_URL in helper_http.ALLOWED_ORIGINS
    assert gateway.HELPER_URL == helper_http.HELPER_URL
    services = gateway.LOCAL_SERVICES
    assert services["helper"].headers["host"] in helper_http.ALLOWED_HOSTS
    assert services["wake"].headers["host"] in wake_service.WAKE_HOSTS
    assert gateway.WAKE_URL == "http://127.0.0.1:%d" % wake_service.PORT


def test_login_is_refused_while_locked_out(gw):
    for _ in range(gateway_auth.MAX_TRIES):
        gw.post("/login", data={"pw": "nope"})
    locked = gw.post("/login", data={"pw": PASSWORD}, follow_redirects=False)
    assert locked.status_code == 429  # even the right password waits


def test_everything_else_needs_a_login(gw):
    page = gw.get("/hud.html", headers={"accept": "text/html"}, follow_redirects=False)
    assert page.status_code == 303 and page.headers["location"] == "/login"
    assert gw.get("/helper/").status_code == 401
    assert gw.post("/voice/upload", content=b"x").status_code == 401
    assert gw.post("/v1/chat/completions", json={}).status_code == 401


def test_public_icons_skip_the_login(gw):
    # A public path gets past the login check and is forwarded; the HUD web server is
    # replaced by a fake one, so the result does not depend on what runs on this PC.
    fake_hud = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _r: httpx.Response(200, stream=httpx.ByteStream(b"icon"))
        )
    )
    gw.app.state.client = fake_hud
    assert gw.get("/hud.webmanifest", follow_redirects=False).status_code == 200
    assert gw.post("/hud.webmanifest").status_code == 401  # only GET/HEAD are public


def test_local_dashboard_behind_the_login(gw, monkeypatch, tmp_path):
    apps = tmp_path / "apps.json"
    apps.write_text('{"mydash": 9999, "../x": 1}', encoding="utf-8")
    monkeypatch.setattr(gateway, "dashboards", gateway.Dashboards())
    html = {"accept": "text/html"}
    page = gw.get("/mydash/", headers=html, follow_redirects=False)
    assert page.headers["location"] == "/login?next=/mydash/"
    assert gw.get("/mydash/api/real").status_code == 401
    ok = gw.post("/login?next=/mydash/", data={"pw": PASSWORD}, follow_redirects=False)
    assert ok.headers["location"] == "/mydash/"
    evil = gw.post(
        "/login?next=//evil.example/", data={"pw": PASSWORD}, follow_redirects=False
    )
    assert evil.headers["location"] == "/hud.html"

    seen, running = [], []

    def backend(r):
        seen.append((str(r.url), r.headers["host"], r.headers["origin"]))
        if r.url.port == 9999 and not running:
            raise httpx.ConnectError("off")
        body = b"fetch('/api/real');x='/apix';y=\"a/api/b\""
        return httpx.Response(
            200,
            headers={"content-type": "text/javascript"},
            stream=httpx.ByteStream(body),
        )

    gw.app.state.client = httpx.AsyncClient(transport=httpx.MockTransport(backend))
    assert "STARTING MYDASH" in gw.get("/mydash/", headers=html).text
    assert gw.get("/mydash/", headers=html).status_code == 503
    assert gw.get("/mydash/a.js").status_code == 502
    starts = [s for s in seen if "8765" in s[0]]
    assert starts == [
        ("http://127.0.0.1:8765/mydash?phone=1", "127.0.0.1:8765", gateway.VITE_URL)
    ]
    running.append(1)
    js = gw.get("/mydash/a.js")
    assert js.text == "fetch('/mydash/api/real');x='/apix';y=\"a/api/b\""
    assert seen[-1] == (
        "http://127.0.0.1:9999/a.js",
        "127.0.0.1:9999",
        "http://127.0.0.1:9999",
    )


@pytest.mark.parametrize(
    "path, base, backend_path",
    [
        ("/helper/m/list", "http://127.0.0.1:8765", "/m/list"),
        ("/helper", "http://127.0.0.1:8765", "/"),
        ("/wake", "http://127.0.0.1:8766", "/"),
        ("/voice/upload", "http://127.0.0.1:8767", "/upload"),
        ("/voices", "http://localhost:5173", "/voices"),
        ("/v1/chat/completions", "http://127.0.0.1:8000", "/v1/chat/completions"),
        ("/api/tools", "http://127.0.0.1:8000", "/api/tools"),
        ("/hud.html", "http://localhost:5173", "/hud.html"),
        ("/helperx", "http://localhost:5173", "/helperx"),
    ],
)
def test_backend_for(path, base, backend_path):
    assert gateway.backend_for(path)[:2] == (base, backend_path)


def test_helper_gets_the_hud_origin_and_no_cookie():
    _base, _path, forced = gateway.backend_for("/helper/hue")
    hdrs = gateway.forwarded_headers(
        {
            "cookie": "jarvis_gw=1.x",
            "origin": "https://evil.example",
            "connection": "close",
            "accept": "*/*",
        },
        forced,
    )
    assert hdrs == {
        "accept": "*/*",
        "host": "127.0.0.1:8765",
        "origin": "http://localhost:5173",
    }


def test_login_without_a_saved_password_is_refused(gw):
    gateway_auth.auth_file().unlink()
    refused = gw.post("/login", data={"pw": ""}, follow_redirects=False)
    assert refused.status_code == 401 and gateway.COOKIE not in refused.cookies


def test_damaged_apps_file_is_reported_once(monkeypatch, tmp_path, caplog):
    monkeypatch.setenv("JARVIS_GATEWAY_DIR", str(tmp_path))
    dashboards = gateway.Dashboards()
    assert dashboards.find("/mydash/") is None and caplog.text == ""  # no file: normal
    (tmp_path / "apps.json").write_text("{half")
    assert dashboards.find("/mydash/") is dashboards.find("/mydash/") is None
    assert caplog.text.count("apps.json cannot be used") == 1


@pytest.fixture
def logged_in(gw, monkeypatch, tmp_path):
    """A logged-in browser, and the addresses that reached a backend."""
    (tmp_path / "apps.json").write_text('{"mydash": 9999}')
    monkeypatch.setattr(gateway, "dashboards", gateway.Dashboards())
    gw.post("/login", data={"pw": PASSWORD}, follow_redirects=False)
    reached = []

    def backend(request):
        reached.append(request.url.path)
        return httpx.Response(200, stream=httpx.ByteStream(b"ok"))

    gw.app.state.client = httpx.AsyncClient(transport=httpx.MockTransport(backend))
    return gw, reached


LINK = {"accept": "text/html", "sec-fetch-site": "cross-site"}  # a click elsewhere
OTHER_SITE = {"origin": "https://evil.example"}


@pytest.mark.parametrize(
    "path, headers",
    [
        ("/helper/hue?room=Kitchen&state=off", LINK),
        ("/helper/hue?room=Kitchen&state=off", OTHER_SITE),
        ("/helper/hue?room=Kitchen&state=off", {"origin": "null"}),
        ("/helper/mydash?phone=1", LINK),
        ("/wake", LINK),
        ("/voice/status", LINK),
        ("/v1/models", LINK),
        ("/api/tools", LINK),
        ("/mydash/api/sync", LINK),
        ("/hud.html", OTHER_SITE),  # a script that reads the page, no visit
    ],
)
def test_another_website_cannot_use_the_services(logged_in, path, headers):
    browser, reached = logged_in
    refused = browser.get(path, headers=headers)
    assert refused.status_code == 403 and refused.text.startswith("refused")
    assert reached == []


def test_another_website_cannot_post(logged_in):
    browser, reached = logged_in
    for headers in (LINK, OTHER_SITE):
        assert browser.post("/v1/chat", headers=headers).status_code == 403
        assert browser.post("/hud.html", headers=headers).status_code == 403
        assert browser.post("/logout", headers=headers).status_code == 403
        assert browser.post("/login", headers=headers).status_code == 403
    assert reached == []


@pytest.mark.parametrize("path", ["/hud.html", "/", "/mydash/", "/voice"])
def test_a_link_on_another_website_may_open_a_page(logged_in, path):
    browser, reached = logged_in
    assert browser.get(path, headers=LINK).status_code == 200
    assert len(reached) == 1


@pytest.mark.parametrize(
    "headers",
    [
        {},  # widget, Shortcuts, curl
        {"sec-fetch-site": "same-origin", "origin": "https://testserver"},
        {"sec-fetch-site": "same-origin", "origin": "null"},  # form, no-referrer page
        {"sec-fetch-site": "none", "accept": "text/html"},  # bookmark
        {"origin": "https://testserver"},  # an older browser
    ],
)
def test_own_pages_and_phone_scripts_reach_the_helper(logged_in, headers):
    browser, reached = logged_in
    assert browser.get("/helper/hue?state=on", headers=headers).status_code == 200
    assert browser.post("/voice/wav", headers=headers).status_code == 200
    assert reached == ["/hue", "/wav"]


class FakeEngine:
    """The live voice engine: answers "heard <message>" and hangs up on "bye"."""

    def __init__(self):
        self.answers = asyncio.Queue()
        self.closed = False

    async def send(self, message):
        await self.answers.put(f"heard {message}")

    def __aiter__(self):
        return self

    async def __anext__(self):
        answer = await self.answers.get()
        if answer == "heard bye":
            raise StopAsyncIteration
        return answer

    async def close(self):
        self.closed = True


def refusal_code(gw, origin):
    with pytest.raises(WebSocketDisconnect) as refused:
        with gw.websocket_connect("/voice/phone", headers={"origin": origin}):
            pass
    return refused.value.code


def test_phone_voice_needs_login_and_own_page(gw, monkeypatch):
    engines = []

    async def connect(_url, **_kwargs):
        engines.append(FakeEngine())
        return engines[-1]

    monkeypatch.setattr(gateway.websockets, "connect", connect)
    assert refusal_code(gw, "https://testserver") == 1008  # no login
    monkeypatch.setattr(gateway, "authed", lambda conn: True)
    assert refusal_code(gw, "https://evil.example") == 1008  # another website
    assert engines == []
    own_page = {"origin": "https://testserver"}
    with gw.websocket_connect("/voice/phone", headers=own_page) as phone:
        phone.send_text("hello")
        assert phone.receive_text() == "heard hello"
        phone.send_text("bye")
        assert phone.receive()["type"] == "websocket.close"
    assert engines[0].closed


def test_phone_is_told_to_try_again_while_the_engine_is_off(gw, monkeypatch):
    async def off(_url, **_kwargs):
        raise OSError("refused")

    monkeypatch.setattr(gateway.websockets, "connect", off)
    monkeypatch.setattr(gateway, "authed", lambda conn: True)
    assert refusal_code(gw, "https://testserver") == 1013
