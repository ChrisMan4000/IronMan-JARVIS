"""Hue tool: control ONE Philips Hue lamp (not a whole room).

What it can do per lamp: on/off, brightness 1-100 %, a colour (name or #hex, only on
colour lamps) and a white temperature in kelvin (only on lamps with white tones).
It reads the lamp back after 0.6 s and reports "Verified: YES/NO".
Lamp names are the ones from the Hue app (hue_light_list shows them).
The lamp helpers here (lamp_info, set_lamp + LampChange, find_lamp) are also used
by the local home-world helper.
"""

from __future__ import annotations

import json
import math
import re
import time
from dataclasses import dataclass
from typing import Any, TypedDict

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import hue_bridge, tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.hue_colors import (
    COLORS,
    hex_to_xy,
    kelvin_to_mired,
    white_hex,
    xy_to_hex,
)
from openjarvis.tools.tool_reply import InputError

TOOL_NAME = "hue_light"
_reply = tool_reply.reply_for(TOOL_NAME)
LAMP_FILLER = ("the", "light", "lights", "lamp", "lamps", "hue", "my", "in", "on", "at")
LAMP_READ_BACK_DELAY = 0.6  # seconds before a single lamp reports its new state
BRI_MAX = 254  # the bridge's brightness scale is 1-254
PERCENT_TO_BRI = BRI_MAX / 100
BRI_TOLERANCE = 2  # percent; rounding on the way to the bridge and back
_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")


class LampCapabilities(TypedDict):
    dim: bool
    color: bool
    ct: bool


class LampInfo(LampCapabilities):
    """Short form of one lamp, used by the tool reply and the home-world helper."""

    id: str
    name: str
    on: bool
    reachable: bool
    bri: int | None  # percent, None when the lamp cannot be dimmed
    hex: str  # approximate display colour


def lamp_capabilities(lamp: dict[str, Any]) -> LampCapabilities:
    """What a lamp can do, judged from the fields its state reports."""
    st = lamp.get("state", {})
    return {"dim": "bri" in st, "color": "xy" in st, "ct": "ct" in st}


def _display_hex(state: dict[str, Any], c: LampCapabilities) -> str:
    if c["color"] and state.get("colormode") == "xy":
        return xy_to_hex(state.get("xy", [0.32, 0.33]))
    if c["ct"]:
        return white_hex(state.get("ct", 366))
    return "#ffe2b0"


def lamp_info(lid: str, lamp: dict[str, Any]) -> LampInfo:
    """Short form of one lamp from the bridge's light record."""
    st, c = lamp.get("state", {}), lamp_capabilities(lamp)
    return {
        "id": lid,
        "name": lamp.get("name", "?"),
        "on": bool(st.get("on")),
        "reachable": bool(st.get("reachable", True)),
        "bri": round(st.get("bri", BRI_MAX) / PERCENT_TO_BRI) if c["dim"] else None,
        "hex": _display_hex(st, c),
        **c,
    }


@dataclass(frozen=True)
class LampChange:
    """One change for one lamp; None or "" leaves that part as it is.

    bri is 1-100 %, color a name from COLORS or #rrggbb, kelvin 2000-6500; brightness,
    colour or kelvin also switch the lamp on.
    """

    on: bool | None = None
    bri: float | str | None = None
    color: str = ""
    kelvin: float | str | None = None


def _given(value: object) -> bool:
    return value not in (None, "")


def _number(value: float | str | None, name: str) -> float:
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        number = math.nan
    if not math.isfinite(number):
        raise InputError("%s must be a number." % name)
    return number


def lamp_state_body(change: LampChange) -> dict[str, Any]:
    """The bridge's state body for a change. Raises InputError for an unknown colour
    or something that is no number."""
    body: dict[str, Any] = {}
    if change.on is not None:
        body["on"] = bool(change.on)
    if _given(change.bri):
        bri = round(_number(change.bri, "brightness") * PERCENT_TO_BRI)
        body["bri"] = max(1, min(BRI_MAX, bri))
    if change.color:
        hx = COLORS.get(change.color.lower().strip(), change.color.strip())
        if not _HEX_COLOR.fullmatch(hx):
            raise InputError("unknown colour")
        body["xy"] = hex_to_xy(hx)
    if change.kelvin:
        body["ct"] = kelvin_to_mired(max(1.0, _number(change.kelvin, "kelvin")))
    if body.keys() & {"bri", "xy", "ct"}:
        body.setdefault("on", True)
    return body


def set_lamp(lid: str, change: LampChange) -> list[dict[str, Any]]:
    """Send one state change to a lamp; return the bridge's per-field success entries.

    Raises InputError for a bad colour or number, hue_bridge.HueBridgeError when the
    bridge refuses, OSError on network trouble.
    """
    return hue_bridge.request("/lights/%s/state" % lid, lamp_state_body(change))


def find_lamp(
    lights: dict[str, dict[str, Any]], name: str, room_ids: set[str] | None = None
) -> str | None:
    """Lamp id for a spoken name: exact, unique partial, then all non-filler words."""
    items = [
        (i, lamp) for i, lamp in lights.items() if room_ids is None or i in room_ids
    ]
    n = name.lower().strip()
    for i, lamp in items:
        if lamp.get("name", "").lower() == n:
            return i
    partial = [i for i, lamp in items if n and n in lamp.get("name", "").lower()]
    if len(partial) == 1:
        return partial[0]
    words = [w for w in n.split() if w not in LAMP_FILLER]
    by_words = [
        i
        for i, lamp in items
        if words and all(w in lamp.get("name", "").lower() for w in words)
    ]
    return by_words[0] if len(by_words) == 1 else None


def _room_lamp_ids(room: str) -> set[str] | None:
    """Lamp ids of the named room, matched like hue_set (None: search all lamps).

    An unknown room raises UnknownRoom: searching the whole house instead could
    switch a lamp in another room.
    """
    if not room:
        return None
    groups = hue_bridge.request("/groups")
    gid, _name = hue_bridge.match_room(groups, room)
    return {str(x) for x in groups[gid].get("lights", [])}


def _check_supported(lamp: dict[str, Any], change: LampChange) -> None:
    """Raise InputError when the lamp cannot do what the change asks for."""
    c, name = lamp_capabilities(lamp), lamp.get("name")
    if change.color and not c["color"]:
        raise InputError("%s cannot show colours (white lamp)." % name)
    if change.kelvin and not c["ct"]:
        raise InputError("%s has no white temperature setting." % name)
    if _given(change.bri) and not c["dim"]:
        raise InputError("%s cannot be dimmed." % name)


def _shows(now: LampInfo, change: LampChange) -> bool:
    """True when the lamp has the asked on/off and brightness. Colour and temperature
    are not compared: a lamp shows the nearest tone it can make."""
    sent = lamp_state_body(change)
    if not now["reachable"] or now["on"] != sent.get("on", now["on"]):
        return False
    if not now["on"] or "bri" not in sent or now["bri"] is None:
        return True
    return abs(now["bri"] - sent["bri"] / PERCENT_TO_BRI) <= BRI_TOLERANCE


def _read_back_report(lid: str, reply: Any, change: LampChange) -> tuple[str, bool]:
    """Wait, read the lamp back, describe it; ok = it did what was asked."""
    time.sleep(LAMP_READ_BACK_DELAY)
    now = lamp_info(lid, hue_bridge.request("/lights/%s" % lid))
    ok = _shows(now, change)
    text = "Sent to lamp %s. Bridge reply: %s. Now: %s%s%s. Verified: %s." % (
        now["name"],
        json.dumps(reply)[:200],
        "ON" if now["on"] else "OFF",
        "" if now["bri"] is None else ", %d%%" % now["bri"],
        "" if not now["color"] else ", colour " + now["hex"],
        "YES" if ok else "NO" if now["reachable"] else "NO (lamp unreachable?)",
    )
    return text, ok


@ToolRegistry.register(TOOL_NAME)
class HueLightTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Control ONE Hue lamp (not a room): state on/off, brightness 1-100,"
                " color (name or #rrggbb, colour lamps only) or kelvin 2000-6500."
                " Lamp name from hue_light_list; add room if the name is not"
                " unique."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "light": {
                        "type": "string",
                        "description": "Lamp name, for example Hue Color Desk.",
                    },
                    "room": {
                        "type": "string",
                        "description": "Optional room name to narrow the search.",
                    },
                    "state": {"type": "string", "description": "on or off (optional)"},
                    "brightness": {
                        "type": "integer",
                        "description": "1-100 percent (optional)",
                    },
                    "color": {
                        "type": "string",
                        "description": "Colour name or #rrggbb (optional)",
                    },
                    "kelvin": {
                        "type": "integer",
                        "description": "White temperature 2000-6500 (optional)",
                    },
                },
                "required": ["light"],
            },
            category="smart-home",
        )

    @tool_reply.errors_as_replies(TOOL_NAME, "Hue error", hue_bridge.KNOWN_ERRORS)
    def execute(self, **params: Any) -> ToolResult:
        state = params.get("state")
        change = LampChange(
            on=hue_bridge.required_power_state(state) if state else None,
            bri=params.get("brightness"),
            color=params.get("color") or "",
            kelvin=params.get("kelvin"),
        )
        if not lamp_state_body(change):
            raise InputError("Say what to change: state, brightness, color or kelvin.")
        lights = hue_bridge.request("/lights")
        room = str(params.get("room", "") or "").strip()
        name = str(params.get("light", "")).strip()
        lid = find_lamp(lights, name, _room_lamp_ids(room))
        if lid is None:
            names = sorted(lamp.get("name", "?") for lamp in lights.values())
            raise InputError(
                "No such lamp (or not unique). Lamps: %s" % ", ".join(names)
            )
        _check_supported(lights[lid], change)
        answer = set_lamp(lid, change)
        hue_bridge.log_change(TOOL_NAME, params)
        text, ok = _read_back_report(lid, answer, change)
        return _reply(text, ok)
