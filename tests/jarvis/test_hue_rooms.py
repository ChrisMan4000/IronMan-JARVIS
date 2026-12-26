"""Hue room tools: switch one room, switch all rooms, list the rooms."""

from __future__ import annotations

import pytest

from openjarvis.tools import hue_bridge
from openjarvis.tools.hue_all_set import HueAllSetTool
from openjarvis.tools.hue_lights import room_report
from openjarvis.tools.hue_set import HueSetTool

from .conftest import GROUPS, LIGHTS


def test_hue_set_switches_and_verifies(bridge):
    r = HueSetTool().execute(room="kitchen lights", state="on")
    assert r.success
    assert bridge.puts == [("/groups/10/action", {"on": True})]
    assert (
        "Sent: Kitchen on." in r.content
        and "Read back light by light: Kitchen: verified on" in r.content
    )


def test_hue_set_unknown_room_lists_rooms(bridge):
    r = HueSetTool().execute(room="garage", state="off")
    assert (
        not r.success
        and r.content == "No such room. Rooms: Sleep, Office, Hallway, Kitchen"
    )
    assert bridge.puts == []


@pytest.mark.parametrize(
    "said, found",
    [("the bar light", True), ("the bars light", True), ("the bark light", False)],
)
def test_only_a_plural_s_may_differ_from_the_room_name(said, found):
    rooms = {"1": {"type": "Room", "name": "Bar"}}
    assert (hue_bridge.find_room(rooms, said) is not None) is found


def test_hue_set_rejects_bad_state(bridge):
    assert (
        HueSetTool().execute(room="Kitchen", state="dim").content
        == "state must be on or off."
    )


def test_hue_set_reports_bridge_reason(monkeypatch):
    def refuse(path, body=None):
        raise hue_bridge.HueBridgeError("unauthorized user")

    monkeypatch.setattr(hue_bridge, "request", refuse)
    r = HueSetTool().execute(room="Kitchen", state="on")
    assert not r.success and r.content == "Hue set error: unauthorized user"


def test_hue_all_set_counts_rooms(bridge):
    r = HueAllSetTool().execute(state="on")
    assert r.success
    assert r.content.splitlines()[0] == (
        "Requested all rooms on. 3 verified, 1 partly (some lights unreachable),"
        " 0 not confirmable (all lights unreachable), 0 failed."
    )
    assert len(bridge.puts) == 4  # rooms only, never the zone


def test_hue_all_set_goes_on_after_a_refused_room(monkeypatch, bridge):
    def refuse_office(path, body=None):
        if body is not None and path.startswith("/groups/4/"):
            raise hue_bridge.HueBridgeError("internal error")
        return bridge(path, body)

    monkeypatch.setattr(hue_bridge, "request", refuse_office)
    r = HueAllSetTool().execute(state="on")
    assert not r.success and "1 failed." in r.content
    assert "Office: FAILED, the bridge did not accept the command" in r.content
    assert len(bridge.puts) == 3  # the other rooms


def test_room_report():
    assert (
        room_report(GROUPS, LIGHTS).splitlines()[0]
        == "Sleep: off - Bed 1 ct (off); Bed 4 ct (off, unreachable)"
    )
