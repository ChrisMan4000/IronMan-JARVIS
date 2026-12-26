"""Single Hue lamps: colours, capabilities, name matching and the hue_light tool."""

from __future__ import annotations

import pytest

from openjarvis.tools import hue_bridge, hue_light
from openjarvis.tools.hue_colors import hex_to_xy, xy_to_hex
from openjarvis.tools.hue_light import (
    HueLightTool,
    LampChange,
    find_lamp,
    lamp_capabilities,
    lamp_info,
    set_lamp,
)
from openjarvis.tools.hue_light_list import lamp_report
from openjarvis.tools.tool_reply import InputError

from .conftest import LIGHTS


def test_colour_conversion():
    assert hex_to_xy("#000000") == [0.3227, 0.329]
    x, y = hex_to_xy("#ff0000")
    assert x > 0.6 and y < 0.4
    assert xy_to_hex([0.3, 0.0]) == "#ffffff"
    back = xy_to_hex(
        hex_to_xy("#ff0000")
    )  # round trip keeps the colour (within rounding)
    assert int(back[1:3], 16) >= 0xF0 and back[3:] == "0000"


def test_lamp_capabilities_and_info():
    assert lamp_capabilities(LIGHTS["12"]) == {"dim": True, "color": True, "ct": True}
    assert lamp_capabilities(LIGHTS["14"]) == {"dim": True, "color": False, "ct": False}
    info = lamp_info("1", LIGHTS["1"])
    assert (
        info["name"] == "Bed 1 ct"
        and info["bri"] == 100
        and info["hex"] == "#ffd6a0"
        and info["ct"]
    )


@pytest.mark.parametrize(
    "name, room_ids, expected",
    [
        ("hue color desk", None, "12"),
        ("desk", None, "12"),
        ("the kitchen strip lamp", None, "17"),
        ("kitchen", None, None),  # two kitchen lamps: refuse instead of guessing
        ("bed", {"1"}, "1"),
    ],
)
def test_find_lamp(name, room_ids, expected):
    assert find_lamp(LIGHTS, name, room_ids) == expected


def test_set_lamp_body(bridge):
    set_lamp("12", LampChange(bri=50, color="red"))
    path, body = bridge.puts[-1]
    assert (
        path == "/lights/12/state"
        and body["on"] is True
        and body["bri"] == 127
        and len(body["xy"]) == 2
    )
    set_lamp("16", LampChange(on=False))
    assert bridge.puts[-1] == ("/lights/16/state", {"on": False})
    with pytest.raises(ValueError):
        set_lamp("12", LampChange(color="mauve-ish"))


def test_hue_light_tool(bridge):
    r = HueLightTool().execute(light="desk", brightness=40)
    assert r.success and "Now: ON, 40%" in r.content and "Verified: YES" in r.content
    r = HueLightTool().execute(light="Hue filament", color="blue")
    assert (
        not r.success and r.content == "Hue filament cannot show colours (white lamp)."
    )


def test_a_lamp_that_did_not_follow_is_no_success(bridge, monkeypatch):
    monkeypatch.setattr(hue_light, "set_lamp", lambda *_: [{"success": {}}])
    r = HueLightTool().execute(light="desk", brightness=3)
    assert not r.success and "Verified: NO" in r.content


def test_hue_light_room_narrows_ambiguous_name(bridge):
    assert not HueLightTool().execute(light="ct", state="on").success  # two "ct" lamps
    r = HueLightTool().execute(light="ct", room="sleep lights", state="on")
    assert not r.success  # both are in Sleep: still ambiguous, nothing switched
    assert bridge.puts == []
    r = HueLightTool().execute(light="strip", room="kitchen", state="on")
    assert r.success and bridge.puts == [("/lights/17/state", {"on": True})]


def test_hue_light_unknown_room_never_searches_the_whole_house(bridge):
    r = HueLightTool().execute(light="desk", room="garage", state="on")
    assert not r.success
    assert r.content == "No such room. Rooms: Sleep, Office, Hallway, Kitchen"
    assert bridge.puts == []


def test_lamp_report():
    lines = lamp_report(
        {**LIGHTS, "x7": {"name": "Odd", "state": {"on": False}}}
    ).splitlines()
    assert lines[0] == "id 1: Bed 1 ct - off" and lines[-1] == "id x7: Odd - off"
    assert "id 14: Hue filament - ON at 79%" in lines


@pytest.mark.parametrize(
    "change, problem",
    [
        (LampChange(color="#zzzzzz"), "unknown colour"),
        (LampChange(color="nocolour"), "unknown colour"),
        (LampChange(bri="bright"), "brightness must be a number"),
        (LampChange(bri=float("nan")), "brightness must be a number"),
        (LampChange(kelvin="warm"), "kelvin must be a number"),
    ],
)
def test_a_wrong_value_is_named_and_nothing_is_sent(bridge, change, problem):
    with pytest.raises(InputError, match=problem):
        set_lamp("12", change)
    assert bridge.puts == []


def test_an_empty_value_leaves_that_part_as_it_is(bridge):
    set_lamp("12", LampChange(on=True, bri="", kelvin=""))
    assert bridge.puts == [("/lights/12/state", {"on": True})]


def test_a_lamp_name_alone_changes_nothing(bridge):
    r = HueLightTool().execute(light="desk")
    assert not r.success and "Say what to change" in r.content


def test_a_bridge_that_is_off_is_explained(monkeypatch):
    def offline(*args, **kwargs):
        raise OSError("no route")

    monkeypatch.setattr(hue_bridge, "request", offline)
    r = HueLightTool().execute(light="desk", state="on")
    assert not r.success and "Cannot reach the Hue bridge" in r.content
