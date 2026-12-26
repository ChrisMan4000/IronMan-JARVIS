"""Tado heating tool: read and control the Tado radiator valves through Tado's cloud.

Actions: status, set, boost, off, resume. Every change is read back; success means
the read-back confirmed it (Tado's cloud can lag, so it is checked a few times).

Security rules:
- Temperatures are checked with a strict range test that also rejects NaN / infinity.
- The login token file is only read here, never printed or logged.
- Changes are logged to tado-set-log.txt (action, zone, result - no secrets).
"""

from __future__ import annotations

import logging
import math
import os
import re
import sys
import time
from datetime import timedelta
from typing import Any

try:  # installed by the installer; without it the tool answers "not set up"
    from PyTado.interface.interface import Tado
    from PyTado.types import OverlayMode, Power
except ImportError:
    Tado = OverlayMode = Power = None

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import device_log, jarvis_home, tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.tool_reply import InputError

TOOL_NAME = "tado_heating"
_reply = tool_reply.reply_for(TOOL_NAME)
TOKEN_FILE = jarvis_home.path("tado-token.json")
LOG_FILE = jarvis_home.path("tado-set-log.txt")
MIN_TEMP = 5.0  # lowest allowed target (deg C)
MAX_TEMP = 25.0  # highest allowed target (deg C)
BOOST_TEMP = 25.0
BOOST_MIN = 30
BOOST_RANGE = (5, 120)  # allowed boost minutes
READ_BACK_TRIES = 3  # Tado's cloud often needs a few seconds to show a change
TADO_READ_BACK_DELAY = 2.0  # seconds between read-back tries
ZONE_FILLER = re.compile(r"\b(the|heating|radiators?|thermostats?|valves?)\b")
CHANGE_ACTIONS = ("set", "boost", "off", "resume")
ACTIONS = ("status", *CHANGE_ACTIONS)
NOT_LOGGED_IN = (
    "Tado is not logged in yet. Run: uv run --no-sync python tools\\tado_login.py"
)


def _valid_temp(t: object) -> bool:
    """True only for a real number from MIN_TEMP to MAX_TEMP (NaN, infinity refused)."""
    return (
        isinstance(t, (int, float)) and math.isfinite(t) and MIN_TEMP <= t <= MAX_TEMP
    )


def _quiet_pytado_loggers() -> None:
    """Silence PyTado's debug output.

    PyTado builds its own Logger objects with their own handler and level, outside the
    logging.getLogger() tree, so a parent logger level does not reach them: they have
    to be found in PyTado's modules.
    """
    for mod_name, mod in list(sys.modules.items()):
        if mod_name.startswith("PyTado") and mod is not None:
            for obj in list(vars(mod).values()):
                if isinstance(obj, logging.Logger):
                    obj.setLevel(logging.WARNING)


def open_tado_api() -> Any:
    """Tado client logged in with the saved token (tools\\tado_login.py creates it).

    Raises FileNotFoundError when there is no token yet; PyTado errors pass through.
    """
    if Tado is None:
        raise RuntimeError("PyTado is not installed (install-jarvis.ps1 adds it)")
    if not os.path.exists(TOKEN_FILE):  # PyTado itself would only fail later, unclearly
        raise FileNotFoundError(TOKEN_FILE)
    _quiet_pytado_loggers()  # PyTado's loggers exist once its modules are imported
    return Tado(token_file_path=str(TOKEN_FILE))  # passes calls on to the logged-in API


def zone_id(zone: Any) -> int:
    """PyTado keeps the zone id only in a private attribute; read it in one place."""
    return zone._id


def find_zone(zones: list[Any], text: object) -> Any:
    """Zone by spoken name: exact, else a unique partial name; else InputError."""
    wanted = " ".join(ZONE_FILLER.sub(" ", str(text or "").lower().strip()).split())
    names = ", ".join(z.name for z in zones)
    exact = [z for z in zones if z.name.lower() == wanted]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        raise InputError("Several zones share that name. Zones: " + names)
    partial = [z for z in zones if wanted and wanted in z.name.lower()]
    if len(partial) == 1:
        return partial[0]
    raise InputError("No such zone. Zones: " + names)


def describe_zone(z: Any) -> str:
    """One readable line describing a zone."""
    power = getattr(z.power, "value", z.power)
    text = "%s: now %s C, target %s C, power %s, heating %s%%" % (
        z.name,
        z.current_temp,
        z.target_temp,
        power,
        z.heating_power_percentage,
    )
    text += ", manual override" if z.overlay_active else ", following schedule"
    if z.open_window:
        text += ", open window detected"
    if not z.available:
        text += " (NOT AVAILABLE)"
    return text


def _temperature(raw: Any, default: float | None = None) -> float:
    """A valid target temperature; InputError explains what is wrong."""
    if raw in (None, ""):
        raw = default
    if raw is None:
        raise InputError("Temperature missing.")
    try:
        temp = float(raw)
    except (TypeError, ValueError):
        raise InputError("Temperature must be a number.") from None
    if not _valid_temp(temp):
        raise InputError(
            "Temperature must be between %s and %s C." % (MIN_TEMP, MAX_TEMP)
        )
    return temp


def matches(action: str, zone: Any, temp: float | None) -> bool:
    """Does a zone read back from Tado show the requested change?"""
    if action in ("set", "boost"):
        target = zone.target_temp
        return (
            bool(zone.overlay_active)
            and target is not None
            and temp is not None
            and abs(float(target) - temp) < 0.1
        )
    if action == "off":
        return str(getattr(zone.power, "value", zone.power)) == "OFF"
    return not zone.overlay_active  # resume: back on the schedule


@ToolRegistry.register(TOOL_NAME)
class TadoHeatingTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Tado heating. Actions: status (all zones), set (room + temperature"
                " 5-25 C, stays until resume), boost (room, 25 C for 30 min;"
                " optional temperature, minutes), off (room), resume (room back to"
                " schedule). Zones: Living Room, Temp Sensor, Kitchen, Bathroom."
                " Pass only the zone name as room."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": list(ACTIONS)},
                    "room": {"type": "string"},
                    "temperature": {"type": "number"},
                    "minutes": {"type": "integer"},
                },
                "required": ["action"],
            },
            category="smart-home",
        )

    def _send(
        self, api: Any, action: str, zid: int, params: dict[str, Any]
    ) -> tuple[str, float | None]:
        """Check the inputs, send the change: (what was sent, target temp or None).

        Raises InputError before anything is sent when an input is wrong.
        """
        if action == "set":
            temp = _temperature(params.get("temperature"))
            api.set_zone_overlay(zid, OverlayMode.MANUAL, set_temp=temp)
            return "set to %s C until resumed" % temp, temp
        if action == "boost":
            temp = _temperature(params.get("temperature"), BOOST_TEMP)
            try:
                mins = int(params.get("minutes") or BOOST_MIN)
            except (TypeError, ValueError):
                raise InputError("Minutes must be a number.") from None
            if not BOOST_RANGE[0] <= mins <= BOOST_RANGE[1]:
                raise InputError("Minutes must be between %s and %s." % BOOST_RANGE)
            api.set_zone_overlay(
                zid, OverlayMode.TIMER, set_temp=temp, duration=timedelta(minutes=mins)
            )
            return "boost to %s C for %s min" % (temp, mins), temp
        if action == "off":
            api.set_zone_overlay(zid, OverlayMode.MANUAL, power=Power.OFF)
            return "heating off until resumed", None
        api.reset_zone_overlay(zid)
        return "back to schedule", None

    @tool_reply.errors_as_replies(
        TOOL_NAME, "Tado error", {FileNotFoundError: NOT_LOGGED_IN}
    )
    def execute(self, **params: Any) -> ToolResult:
        action = str(params.get("action", "")).lower().strip()
        api = open_tado_api()
        zones = api.get_zones()
        if action == "status":  # read-only
            return _reply("\n".join(describe_zone(z) for z in zones))
        if action not in CHANGE_ACTIONS:
            raise InputError("Unknown action. Use %s." % tool_reply.one_of(ACTIONS))
        zone = find_zone(zones, params.get("room"))
        zid = zone_id(zone)
        sent, temp = self._send(api, action, zid, params)
        device_log.append_change(LOG_FILE, "%s | %s | %s" % (action, zone.name, sent))
        for _ in range(READ_BACK_TRIES):
            time.sleep(TADO_READ_BACK_DELAY)
            now = next(z for z in api.get_zones() if zone_id(z) == zid)
            ok = matches(action, now, temp)
            if ok:
                break
        text = "Sent: %s %s. Read back from Tado: %s. Verified: %s" % (
            zone.name,
            sent,
            describe_zone(now),
            "YES" if ok else "NO (Tado may need a few more seconds)",
        )
        return _reply(text, ok)
