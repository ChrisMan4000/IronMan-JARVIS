"""hwstats: the routes of the helper, public and private."""

from __future__ import annotations

from types import SimpleNamespace

import helper_http
import hwstats

from .fake_request import HUD, FakeRequest


def _get(path, **headers):
    h = FakeRequest(path, **headers)
    h.routes = hwstats.HelperHandler.routes
    hwstats.HelperHandler.do_GET(h)
    return h


def test_routing(monkeypatch):
    monkeypatch.setattr(
        hwstats.HelperHandler,
        "routes",
        {
            **hwstats.ROUTES,
            "/home/state": lambda h: helper_http.send(h, 200, {"home": 1}),
        },
    )
    assert _get("/", host="evil.example:8765").code == 403
    assert _get("/nothing").code == 404
    assert _get("/home/state").json() == {"home": 1}
    assert _get("/hue?room=x&state=on").code == 403  # not from the HUD
    assert "cpu_load" in _get("/").json()


def test_private_routes(monkeypatch):
    monkeypatch.setattr(hwstats, "hwstats_private", None)  # no private file
    assert hwstats.private_routes() == {}
    private = SimpleNamespace(routes=lambda: {"/a": 1})
    monkeypatch.setattr(hwstats, "hwstats_private", private)
    assert hwstats.private_routes() == {"/a": 1}


def test_a_failing_route_still_gets_an_answer(monkeypatch, caplog):
    def locked(_h):
        raise PermissionError("C:/secret/file.pdf")

    monkeypatch.setattr(hwstats.HelperHandler, "routes", {"/doc": locked})
    h = _get("/doc?f=file.pdf")
    assert h.code == 500 and h.json() == {"error": "PermissionError"}
    assert "C:/secret/file.pdf" in caplog.text


def test_a_browser_that_left_is_no_error(monkeypatch, caplog):
    def gone(_h):
        raise BrokenPipeError

    monkeypatch.setattr(hwstats.HelperHandler, "routes", {"/doc": gone})
    assert _get("/doc").code is None and caplog.text == ""


class FakeTool:
    """Stands in for a tool class; remembers what it was asked."""

    def __init__(self):
        self.asked = []

    def __call__(self):
        return self

    def execute(self, **params):
        self.asked.append(params)
        return SimpleNamespace(success=True, content="x" * 9000)


def test_tado_shortcut_only_turns_off_or_resumes(monkeypatch):
    tado = FakeTool()
    monkeypatch.setattr(hwstats, "TadoHeatingTool", tado)
    refused = _get("/tado?action=set&room=Bath&temperature=25", origin=HUD).json()
    assert refused["ok"] is False and tado.asked == []
    assert _get("/tado?action=off&room=Bath", origin=HUD).json()["ok"]
    assert tado.asked == [{"action": "off", "room": "Bath"}]


def test_news_shortcut_only_reads_the_built_in_feeds(monkeypatch):
    news = FakeTool()
    monkeypatch.setattr(hwstats, "RssNewsTool", news)
    assert not _get("/news?feed=https://evil.example/", origin=HUD).json()["ok"]
    assert _get("/news?feed=bbc&limit=99", origin=HUD).json()["ok"]
    assert news.asked == [{"feed": "bbc", "limit": "99"}]  # the tool caps it


def test_search_shortcut_limits_question_and_answer(monkeypatch):
    web = FakeTool()
    monkeypatch.setattr(hwstats, "WebSearchTool", web)
    assert not _get("/search?q=%20", origin=HUD).json()["ok"] and web.asked == []
    reply = _get("/search?q=" + "a" * 500, origin=HUD).json()
    assert len(reply["text"]) == hwstats.SEARCH_REPLY_CHARS
    assert web.asked == [{"query": "a" * 200, "max_results": 5}]
