"""Hue tool: switch ALL Philips Hue rooms on or off and report per room.

Each room is switched, then every light is checked on its own (on/off and
reachable) with hue_bridge.room_verdict, the check hue_set uses too.
"""

from __future__ import annotations

import logging
import time
from typing import Any

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import hue_bridge, tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec

logger = logging.getLogger(__name__)

TOOL_NAME = "hue_all_set"
_reply = tool_reply.reply_for(TOOL_NAME)


def _switch_rooms(rooms: list[tuple[str, str]], want_on: bool) -> set[str]:
    """Switch every room; returns the ids the bridge accepted.

    A refused room does not stop the others: it is reported as FAILED later.
    """
    accepted = set()
    for gid, name in rooms:
        try:
            hue_bridge.set_room_power(gid, want_on)
            accepted.add(gid)
        except Exception:
            logger.exception("Hue room %s was not switched", name)
    return accepted


def _summary(verdicts: list[str], want_on: bool) -> str:
    """The first line of the reply: how many rooms ended in which verdict."""
    return (
        "Requested all rooms %s. %d verified, %d partly (some lights"
        " unreachable), %d not confirmable (all lights unreachable),"
        " %d failed."
        % (
            "on" if want_on else "off",
            verdicts.count(hue_bridge.VERIFIED),
            verdicts.count(hue_bridge.PARTLY),
            verdicts.count(hue_bridge.UNCONFIRMABLE),
            verdicts.count(hue_bridge.FAILED),
        )
    )


@ToolRegistry.register(TOOL_NAME)
class HueAllSetTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Switch ALL Philips Hue lights (every room, whole house) on or off."
                " Report exactly what it returns, including rooms that could not be"
                " confirmed."
            ),
            parameters={
                "type": "object",
                "properties": {"state": {"type": "string", "description": "on or off"}},
                "required": ["state"],
            },
            category="smart-home",
        )

    @tool_reply.errors_as_replies(
        TOOL_NAME, "Hue all set error", hue_bridge.KNOWN_ERRORS
    )
    def execute(self, **params: Any) -> ToolResult:
        want_on = hue_bridge.required_power_state(params.get("state"))
        groups = hue_bridge.request("/groups")
        rooms = hue_bridge.rooms(groups)
        if not rooms:
            return _reply("No rooms found.", ok=False)
        accepted = _switch_rooms(rooms, want_on)
        if accepted:
            hue_bridge.log_change(TOOL_NAME, params)
        time.sleep(hue_bridge.ROOM_READ_BACK_DELAY)
        lights = hue_bridge.request("/lights")
        results = [
            hue_bridge.room_verdict(
                name,
                [str(lid) for lid in groups[gid].get("lights", [])],
                lights,
                gid in accepted,
                want_on,
            )
            for gid, name in rooms
        ]
        verdicts = [verdict for verdict, _line in results]
        lines = [_summary(verdicts, want_on), *(line for _verdict, line in results)]
        return _reply("\n".join(lines), ok=hue_bridge.FAILED not in verdicts)
