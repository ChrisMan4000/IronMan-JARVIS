"""Hue tool: ONE tool for all Philips Hue actions (saves prompt tokens).

It only dispatches to the existing tools (hue_lights, hue_light_list, hue_set,
hue_all_set, hue_light), so their logic, room matching and read-back stay the same.
Those five stay registered (HUD helper and tests use them) but are no longer
listed in config.toml.
"""

from __future__ import annotations

from typing import Any

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.hue_all_set import HueAllSetTool
from openjarvis.tools.hue_light import HueLightTool
from openjarvis.tools.hue_light_list import HueLightListTool
from openjarvis.tools.hue_lights import HueLightsTool
from openjarvis.tools.hue_set import HueSetTool

TOOL_NAME = "hue"

# action -> (tool class, parameters passed on)
_ACTIONS = {
    "status": (HueLightsTool, ()),
    "lamps": (HueLightListTool, ()),
    "room": (HueSetTool, ("room", "state")),
    "all": (HueAllSetTool, ("state",)),
    "lamp": (HueLightTool, ("light", "room", "state", "brightness", "color", "kelvin")),
}

_fail = tool_reply.failure_for(TOOL_NAME)


@ToolRegistry.register(TOOL_NAME)
class HueTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Philips Hue lights. Actions: status (which rooms are on), lamps"
                " (list single lamps), room (switch one room: room + state on/off),"
                " all (all lights: state), lamp (ONE lamp: light name, optional"
                " room, state, brightness 1-100, color name or #rrggbb, kelvin"
                " 2000-6500). Report exactly what it returns."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": list(_ACTIONS)},
                    "room": {"type": "string"},
                    "state": {"type": "string", "description": "on or off"},
                    "light": {"type": "string", "description": "lamp name"},
                    "brightness": {"type": "integer"},
                    "color": {"type": "string"},
                    "kelvin": {"type": "integer"},
                },
                "required": ["action"],
            },
            category="smart-home",
        )

    def execute(self, **params: Any) -> ToolResult:
        action = str(params.get("action", "")).strip().lower()
        if action not in _ACTIONS:
            return _fail("action must be one of: %s." % ", ".join(_ACTIONS))
        cls, keys = _ACTIONS[action]
        sub = {k: params[k] for k in keys if params.get(k) not in (None, "")}
        res = cls().execute(**sub)
        return ToolResult(tool_name=TOOL_NAME, content=res.content, success=res.success)
