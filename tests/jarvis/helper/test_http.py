"""helper_http: who may ask, and how answers are sent."""

from __future__ import annotations

from types import SimpleNamespace

import helper_http
import pytest

from .fake_request import HUD, FakeRequest


@pytest.mark.parametrize(
    "host, ok",
    [
        ("127.0.0.1:8765", True),
        ("LOCALHOST:8765", True),
        ("evil.example:8765", False),
        ("127.0.0.1", False),
    ],
)
def test_host_check_stops_dns_rebinding(host, ok):
    assert helper_http.host_ok(FakeRequest(host=host)) is ok


@pytest.mark.parametrize(
    "origin, referer, trusted",
    [
        (HUD, None, HUD),
        ("http://evil.example", HUD + "/", None),  # an Origin header always wins
        (None, HUD + "/hud.html", HUD),
        (None, HUD, HUD),
        (None, "http://localhost:51730/", None),  # same prefix, different port
        (None, None, None),
    ],
)
def test_trusted_origin(origin, referer, trusted):
    assert (
        helper_http.trusted_origin(FakeRequest(origin=origin, referer=referer))
        == trusted
    )


def test_cors_header_only_for_the_hud():
    h = FakeRequest(origin=HUD)
    helper_http.send(h, 200, {"a": 1})
    assert h.sent_headers["Access-Control-Allow-Origin"] == HUD and h.json() == {"a": 1}
    other = FakeRequest(origin="http://evil.example")
    helper_http.send(other, 200, {"a": 1})
    assert "Access-Control-Allow-Origin" not in other.sent_headers


def test_tool_route_refuses_other_sites_and_wraps_results():
    calls = []
    route = helper_http.trusted_tool_route(
        "hue", lambda q: calls.append(q) or SimpleNamespace(success=True, content="ok")
    )
    refused = FakeRequest("/hue?room=kitchen", origin="http://evil.example")
    route(refused)
    assert refused.code == 403 and calls == []
    allowed = FakeRequest("/hue?room=kitchen&state=on", origin=HUD)
    route(allowed)
    assert allowed.json() == {"ok": True, "text": "ok"} and calls == [
        {"room": "kitchen", "state": "on"}
    ]


def test_tool_reply_hides_crashes_and_passes_refusals():
    def boom():
        raise RuntimeError("secret detail")

    assert helper_http.tool_reply("tado", boom) == {
        "ok": False,
        "text": "tado error: RuntimeError",
    }
    refusal = {"ok": False, "text": "refused"}
    assert helper_http.tool_reply("tado", lambda: refusal) is refusal
    long = helper_http.tool_reply(
        "search", lambda: SimpleNamespace(success=True, content="x" * 50), max_chars=10
    )
    assert long["text"] == "x" * 10


def test_the_error_behind_a_short_reply_is_logged(caplog):
    def boom():
        raise RuntimeError("what really happened")

    helper_http.tool_reply("tado", boom)
    assert "what really happened" in caplog.text
