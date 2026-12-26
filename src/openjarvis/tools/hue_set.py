"""Hue tool: switch ONE Philips Hue room on or off right away, then read the state back.

Used by the combined hue tool (hue_control) and the HUD /hue route.
Room matching rules live in hue_bridge.find_room.
"""

from __future__ import annotations

from typing import Any

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import hue_bridge, tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec

TOOL_NAME = "hue_set"
_reply = tool_reply.reply_for(TOOL_NAME)


@ToolRegistry.register(TOOL_NAME)
class HueSetTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Switch one Philips Hue room on or off. Reads the state back."
                " Report exactly what it returns."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "room": {
                        "type": "string",
                        "description": "Exact room name, for example Kitchen.",
                    },
                    "state": {"type": "string", "description": "on or off"},
                },
                "required": ["room", "state"],
            },
            category="smart-home",
        )

    @tool_reply.errors_as_replies(TOOL_NAME, "Hue set error", hue_bridge.KNOWN_ERRORS)
    def execute(self, **params: Any) -> ToolResult:
        want_on = hue_bridge.required_power_state(params.get("state"))
        spoken = str(params.get("room", "")).strip()
        gid, name = hue_bridge.match_room(hue_bridge.request("/groups"), spoken)
        answer = hue_bridge.set_room_power(gid, want_on)
        hue_bridge.log_change(TOOL_NAME, params)
        text, ok = hue_bridge.read_back_report(gid, name, want_on, answer)
        return _reply(text, ok)
