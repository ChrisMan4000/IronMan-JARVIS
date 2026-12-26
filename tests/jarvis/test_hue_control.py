"""The combined hue tool: each action reaches the right Hue tool."""

from __future__ import annotations

import pytest

from openjarvis.tools.hue_control import HueTool


@pytest.mark.parametrize(
    "params, put",
    [
        (
            {"action": "room", "room": "Office", "state": "on"},
            ("/groups/4/action", {"on": True}),
        ),
        (
            {"action": " LAMP ", "light": "desk", "state": "off"},
            ("/lights/12/state", {"on": False}),
        ),
    ],
)
def test_action_switches(bridge, params, put):
    r = HueTool().execute(**params)
    assert (r.tool_name, r.success) == ("hue", True)
    assert bridge.puts == [put]


def test_all_switches_every_room_and_ignores_other_parameters(bridge):
    assert HueTool().execute(action="all", state="on", room="Office").success
    assert len(bridge.puts) == 4


@pytest.mark.parametrize(
    "action, line", [("status", "Hallway: ON"), ("lamps", "id 12: Hue Color Desk")]
)
def test_reports_change_nothing(bridge, action, line):
    r = HueTool().execute(action=action, state="off", brightness=5)
    assert r.success and line in r.content and bridge.puts == []


def test_empty_optional_parameters_are_dropped(bridge):
    r = HueTool().execute(action="lamp", light="Hue filament", state="on", color="")
    assert r.success


def test_failure_of_the_inner_tool_is_passed_on(bridge):
    r = HueTool().execute(action="room", room="garage", state="on")
    assert not r.success and r.tool_name == "hue"
    assert r.content.startswith("No such room.")


def test_unknown_action_lists_the_actions(bridge):
    r = HueTool().execute(action="disco")
    assert not r.success and bridge.puts == []
    assert r.content == "action must be one of: status, lamps, room, all, lamp."
