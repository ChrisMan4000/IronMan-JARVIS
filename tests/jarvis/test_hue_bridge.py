"""Hue bridge client: address and key checks, room matching, read-back verdicts."""

from __future__ import annotations

import io
import json
import logging

import pytest

from openjarvis.tools import hue_bridge
from openjarvis.tools.hue_set import HueSetTool
from openjarvis.tools.tool_reply import InputError

from .conftest import GROUPS, LIGHTS


@pytest.mark.parametrize(
    "spoken, expected",
    [
        ("Kitchen", ("10", "Kitchen")),
        ("kitchens", ("10", "Kitchen")),
        ("hall", ("5", "Hallway")),
        ("the office lights", ("4", "Office")),
        ("sleep lights", ("1", "Sleep")),
        ("cocktail hallway", None),  # strict on purpose: never guess a room
        ("", None),
        ("Kitchen I", None),  # zones are not rooms
    ],
)
def test_find_room(spoken, expected):
    assert hue_bridge.find_room(GROUPS, spoken) == expected


def test_find_room_ambiguous_partial_is_refused():
    groups = {
        "1": {"type": "Room", "name": "Office A"},
        "2": {"type": "Room", "name": "Office B"},
    }
    assert hue_bridge.find_room(groups, "office") is None


def test_rooms_ignores_zones():
    assert [name for _gid, name in hue_bridge.rooms(GROUPS)] == [
        "Sleep",
        "Office",
        "Hallway",
        "Kitchen",
    ]


def test_power_state():
    assert hue_bridge.required_power_state("on") is True
    assert hue_bridge.required_power_state(" OFF ") is False
    for wrong in ("dim", None):
        with pytest.raises(InputError, match="on or off"):
            hue_bridge.required_power_state(wrong)


def test_an_unknown_room_names_the_rooms():
    assert hue_bridge.match_room(GROUPS, "office lights") == ("4", "Office")
    with pytest.raises(
        hue_bridge.UnknownRoom, match="Rooms: Sleep, Office, Hallway, Kitchen"
    ):
        hue_bridge.match_room(GROUPS, "garage")


class _Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def key_file(tmp_path, monkeypatch):
    path = tmp_path / "hue-key.txt"
    path.write_text("secret-key\n", encoding="utf-8")
    monkeypatch.setattr(hue_bridge, "KEY_FILE", str(path))
    return path


def test_bridge_address_is_read_on_every_call(monkeypatch):
    monkeypatch.setenv("HUE_BRIDGE_IP", "10.0.0.2")
    assert hue_bridge.bridge_address() == "10.0.0.2"
    monkeypatch.setenv("HUE_BRIDGE_IP", " 10.0.0.3 ")
    assert hue_bridge.bridge_address() == "10.0.0.3"


def test_request_without_address_says_so(monkeypatch, key_file):
    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: "")
    with pytest.raises(hue_bridge.HueBridgeError, match="no bridge address"):
        hue_bridge.request("/lights")


@pytest.mark.parametrize("addr", ["10.0.0.2/evil", "user@10.0.0.2", "file://x"])
def test_request_refuses_odd_addresses(monkeypatch, key_file, addr):
    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: addr)
    with pytest.raises(hue_bridge.HueBridgeError, match="not a plain host"):
        hue_bridge.request("/lights")


def test_request_builds_url_and_reports_bridge_errors(monkeypatch, key_file):
    seen = []

    def fake_urlopen(req, timeout):
        seen.append((req.full_url, req.get_method(), req.data, timeout))
        return _Reply(
            json.dumps(
                [{"error": {"type": 1, "description": "unauthorized user"}}]
            ).encode()
        )

    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: "10.0.0.2")
    monkeypatch.setattr(hue_bridge.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(hue_bridge.HueBridgeError, match="unauthorized user") as err:
        hue_bridge.request("/groups/4/action", {"on": True})
    assert seen == [
        (
            "http://10.0.0.2/api/secret-key/groups/4/action",
            "PUT",
            b'{"on": true}',
            hue_bridge.TIMEOUT,
        )
    ]
    assert hue_bridge.error_text(err.value) == "unauthorized user"
    assert (
        hue_bridge.error_text(OSError("http://10.0.0.2/api/secret-key")) == "OSError"
    )  # never leaks the key


def test_only_changes_that_were_sent_are_logged(monkeypatch, bridge, tmp_path):
    log = tmp_path / "hue-set-log.txt"
    monkeypatch.setattr(hue_bridge, "LOG_FILE", log)
    HueSetTool().execute(room="garage", state="on")
    HueSetTool().execute(room="Kitchen", state="dim")
    assert not log.exists()
    HueSetTool().execute(room="Kitchen", state="on")
    (line,) = log.read_text().splitlines()
    assert line.endswith("hue_set {'room': 'Kitchen', 'state': 'on'}")


NAMES = {
    "bridge.lan": ["192.168.1.20"],
    "hue.home.example": ["2001:db8:1::20", "192.168.1.20"],
    "public.example": ["93.184.215.14"],
}


@pytest.mark.parametrize(
    "addr, sent",
    [
        ("philips-hue.local", True),
        ("Hue-Bridge", True),
        ("bridge.lan:80", True),
        ("hue.home.example", True),  # one of its addresses is at home
        ("public.example", False),
    ],
)
def test_a_host_name_must_lead_to_the_home_network(monkeypatch, key_file, addr, sent):
    def look_up(host, _port, proto):
        return [(0, 0, 0, "", (ip, 0)) for ip in NAMES[host]]  # .local is not asked

    asked = []

    def urlopen(req, timeout):
        asked.append(req.host)
        return _Reply(b"{}")

    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: addr)
    monkeypatch.setattr(hue_bridge.socket, "getaddrinfo", look_up)
    monkeypatch.setattr(hue_bridge.urllib.request, "urlopen", urlopen)
    if sent:
        assert hue_bridge.request("/lights") == {}
    else:
        with pytest.raises(hue_bridge.HueBridgeError, match="private network address"):
            hue_bridge.request("/lights")
    assert asked == ([addr] if sent else [])


@pytest.mark.parametrize("addr", ["8.8.8.8", "8.8.8.8:80"])
def test_app_key_is_never_sent_to_a_public_address(monkeypatch, key_file, addr):
    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: addr)
    monkeypatch.setattr(
        hue_bridge.urllib.request, "urlopen", lambda *a, **k: pytest.fail("sent")
    )
    with pytest.raises(hue_bridge.HueBridgeError, match="private network address"):
        hue_bridge.request("/lights")


def test_missing_key_tells_the_user_to_pair(monkeypatch, tmp_path):
    monkeypatch.setattr(hue_bridge, "KEY_FILE", tmp_path / "hue-key.txt")
    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: "10.0.0.2")
    r = HueSetTool().execute(room="Kitchen", state="on")
    assert not r.success and "not paired yet" in r.content


def test_damaged_key_is_refused_without_showing_it(monkeypatch, key_file):
    key_file.write_text("secret key", encoding="utf-8")
    monkeypatch.setattr(hue_bridge, "bridge_address", lambda: "10.0.0.2")
    with pytest.raises(hue_bridge.HueBridgeError) as err:
        hue_bridge.request("/lights")
    assert "secret" not in str(err.value)


@pytest.mark.parametrize(
    "ids, sent, verdict",
    [
        (["16", "17"], True, hue_bridge.VERIFIED),
        (["1", "2"], True, hue_bridge.PARTLY),  # Bed 4 is unreachable
        (["2"], True, hue_bridge.UNCONFIRMABLE),
        (["16"], False, hue_bridge.FAILED),
        (
            ["16", "99"],
            True,
            hue_bridge.PARTLY,
        ),  # a lamp missing from /lights must not crash the report
    ],
)
def test_room_verdict(ids, sent, verdict):
    lights = json.loads(json.dumps(LIGHTS))
    for lid in ("1", "16", "17"):
        lights[lid]["state"]["on"] = True
    assert (
        hue_bridge.room_verdict("Room", ids, lights, sent, want_on=True)[0] == verdict
    )


def test_room_verdict_mismatch():
    assert (
        hue_bridge.room_verdict("Kitchen", ["16"], LIGHTS, True, want_on=True)[0]
        == hue_bridge.FAILED
    )


def test_unexpected_error_is_logged_and_answered_shortly(monkeypatch, bridge, caplog):
    def broken(path, body=None):
        raise KeyError("lights")

    monkeypatch.setattr(hue_bridge, "request", broken)
    with caplog.at_level(logging.ERROR, logger="openjarvis.tools.hue_set"):
        r = HueSetTool().execute(room="Kitchen", state="on")
    assert not r.success and r.content == "Hue set error: KeyError"
    assert caplog.records[0].exc_info[0] is KeyError
