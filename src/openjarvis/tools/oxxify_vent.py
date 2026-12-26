"""Oxxify ventilation tool: Oxxify smart 50 units (Blauberg Vento protocol).

Local only: UDP port 4000 inside your Wi-Fi, no cloud, no account.
Settings (unit address, id, password) live in ~/.openjarvis/oxxify.json, written by
`uv run --no-sync python tools\\oxxify.py setup`. The password never goes into this
repo or into a log.

Actions: status, on, off, speed (1-3), mode (ventilation / heat recovery / supply
air), night (8 h on speed 1), party (4 h on speed 3), timer_off, humidity (target
40-80 %, turns the humidity sensor on). Every change is read back from the unit;
success means the read-back confirmed it.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections.abc import Callable
from typing import Any, TypedDict, TypeVar, cast

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import device_log, jarvis_home, tool_reply
from openjarvis.tools import oxxify_protocol as proto
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.oxxify_protocol import (
    DEFAULT_PASSWORD,
    F_WRITE,
    MODES,
    P_HUM_ON,
    P_HUM_SET,
    P_MODE,
    P_POWER,
    P_SPEED,
    P_TIMER,
    TIMERS,
    AuthError,
    VentStatus,
)
from openjarvis.tools.tool_reply import InputError

logger = logging.getLogger(__name__)

T = TypeVar("T")

TOOL_NAME = "oxxify_vent"
_reply = tool_reply.reply_for(TOOL_NAME)
CFG_FILE = jarvis_home.path("oxxify.json")
LOG_FILE = jarvis_home.path("oxxify-set-log.txt")
DEFAULT_NAME = "Ventilation"
_RUN_SETUP = "Run: uv run --no-sync python tools\\oxxify.py setup"
VENT_READ_BACK_DELAY = 1.0  # seconds before the unit reports a change

# Words that pick a mode, in this order ("recovery ventilation" -> heat recovery).
MODE_WORDS = (
    (1, ("recover", "regen", "alternat")),
    (2, ("supply",)),
    (0, ("vent", "exhaust")),
)

# The HUD helper and the tool may rediscover at the same time.
_cfg_lock = threading.Lock()


# ---------------------------------------------------------------------------- settings
class VentConfig(TypedDict):
    """oxxify.json."""

    ip: str
    id: str  # the unit's own id; finds it again under a new address
    password: str
    name: str


def load_cfg() -> VentConfig:
    """Saved settings, with the defaults for password and name filled in.

    Raises OSError without a readable file, ValueError when it is damaged or does not
    name the unit.
    """
    with open(CFG_FILE, encoding="utf-8") as f:
        cfg = json.load(f)
    if not isinstance(cfg, dict) or not (cfg.get("ip") and cfg.get("id")):
        raise ValueError("oxxify.json names no unit (ip and id)")
    defaults = {"password": DEFAULT_PASSWORD, "name": DEFAULT_NAME}
    return cast(VentConfig, {**defaults, **cfg})


class SettingsError(Exception):
    """There is no usable oxxify.json; the message tells the user what to run."""


def load_cfg_for_user() -> VentConfig:
    """load_cfg() with SettingsError for the user; a damaged file is also logged."""
    try:
        return load_cfg()
    except FileNotFoundError as exc:
        raise SettingsError("Ventilation is not set up yet. " + _RUN_SETUP) from exc
    except (OSError, ValueError) as exc:
        logger.warning("%s cannot be read: %s", CFG_FILE, exc)
        raise SettingsError(
            "The ventilation settings file (oxxify.json) is damaged. " + _RUN_SETUP
        ) from exc


def save_cfg(cfg: VentConfig) -> None:
    jarvis_home.write_text_atomic(CFG_FILE, json.dumps(cfg, indent=2))


def call_with_rediscovery(cfg: VentConfig, fn: Callable[[str], T]) -> T:
    """Run fn(ip); if the unit got a new address from the router, find it by its id.

    The new address is saved to oxxify.json. Raises OSError when the unit is not found.
    """
    try:
        return fn(cfg["ip"])
    except OSError:
        for ip, did in proto.discover(cfg["password"]):
            if did == cfg["id"] and ip != cfg["ip"]:
                with _cfg_lock:
                    cfg["ip"] = ip
                    save_cfg(cfg)
                return fn(ip)
        raise


def read_configured_status(cfg: VentConfig) -> VentStatus:
    """Status of the configured unit, finding it again if its address changed."""
    return call_with_rediscovery(
        cfg, lambda ip: proto.read_status(ip, cfg["id"], cfg["password"])
    )


def describe(st: VentStatus, name: str = DEFAULT_NAME) -> str:
    """One readable line about the unit."""
    if not st["power"]:
        return "%s: OFF" % name
    speed = "manual" if st["speed"] == 255 else str(st["speed"])
    text = "%s: ON, speed %s, mode %s" % (name, speed, st["mode"])
    if st["timer"] != "off":
        text += ", %s timer running" % st["timer"]
    if st["humidity"] is not None:
        text += ", room humidity %s%%" % st["humidity"]
    if st["humidity_sensor_on"] and st["humidity_target"]:
        text += " (target %s%%)" % st["humidity_target"]
    if st["fan_rpm"]:
        text += ", fan %s rpm" % st["fan_rpm"]
    if st["filter_due"]:
        text += ", FILTER NEEDS CHANGING"
    elif st["filter_days_left"] is not None:
        text += ", filter due in %s days" % st["filter_days_left"]
    if st["alarm"] != "none":
        text += ", %s reported" % st["alarm"].upper()
    return text


# ---------------------------------------------------------------------------- planning
Plan = tuple[dict[int, int], Callable[[VentStatus], bool]]  # (writes, read-back check)


def _first_number(value: str) -> int | None:
    """The first number in a text: 60 for "60 %" and for "60.0"."""
    found = re.search(r"\d+", value)
    return int(found.group()) if found else None


def mode_from_words(value: str) -> int | None:
    for mode, words in MODE_WORDS:
        if any(w in value for w in words):
            return mode
    return None


TIMER_ACTIONS = {"night": 1, "party": 2, "timer_off": 0}
HUMIDITY_RANGE = (40, 80)  # percent; the unit offers steps of 10


def _plan_speed(value: str) -> Plan:
    n = _first_number(value)
    if n not in (1, 2, 3):
        raise InputError("Speed must be 1, 2 or 3.")
    return {P_POWER: 1, P_SPEED: n}, lambda s: s["power"] and s["speed"] == n


def _plan_mode(value: str) -> Plan:
    m = mode_from_words(value)
    if m is None:
        raise InputError("Mode must be ventilation, heat recovery or supply air.")
    return {P_POWER: 1, P_MODE: m}, lambda s: s["power"] and s["mode"] == MODES[m]


def _plan_humidity(value: str) -> Plan:
    h = _first_number(value) or 0
    if not HUMIDITY_RANGE[0] <= h <= HUMIDITY_RANGE[1]:
        raise InputError("Humidity target must be between 40 and 80 percent.")
    h = int(round(h / 10.0) * 10)
    return {P_HUM_ON: 1, P_HUM_SET: h}, (
        lambda s: s["humidity_sensor_on"] and s["humidity_target"] == h
    )


def _timer_planner(timer: int) -> Callable[[str], Plan]:
    name = TIMERS[timer]
    if timer == 0:  # switching the timer off leaves the unit on or off as it is
        return lambda _v: ({P_TIMER: 0}, lambda s: s["timer"] == name)
    writes = {P_POWER: 1, P_TIMER: timer}
    return lambda _v: (writes, lambda s: s["power"] and s["timer"] == name)


PLANNERS: dict[str, Callable[[str], Plan]] = {
    "on": lambda _v: ({P_POWER: 1}, lambda s: s["power"]),
    "off": lambda _v: ({P_POWER: 0}, lambda s: not s["power"]),
    "speed": _plan_speed,
    "mode": _plan_mode,
    **{name: _timer_planner(timer) for name, timer in TIMER_ACTIONS.items()},
    "humidity": _plan_humidity,
}
ACTIONS = ("status", *PLANNERS)


def plan_change(action: str, value: str) -> Plan:
    """What to write for an action and how to check it afterwards.

    Raises InputError for an unknown action or a value outside the allowed range.
    """
    planner = PLANNERS.get(action)
    if planner is None:
        raise InputError("Unknown action. Use %s." % tool_reply.one_of(ACTIONS))
    return planner(value)


# ---------------------------------------------------------------------------- the tool
KNOWN_ERRORS: dict[type[Exception], str] = {
    SettingsError: "{error}",
    AuthError: (
        "The ventilation unit refused the password. Run tools\\oxxify.py setup again."
    ),
    OSError: ("The ventilation unit did not answer (is it powered and on the Wi-Fi?)."),
}


@ToolRegistry.register(TOOL_NAME)
class OxxifyVentTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Oxxify ventilation. Actions: status, on, off, speed (value 1-3),"
                " mode (value: ventilation, heat recovery or supply air), night (8"
                " h on speed 1), party (4 h on speed 3), timer_off, humidity (value"
                " 40-80, target humidity)."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": list(ACTIONS)},
                    "value": {"type": "string"},
                },
                "required": ["action"],
            },
            category="smart-home",
        )

    @tool_reply.errors_as_replies(TOOL_NAME, "Ventilation error", KNOWN_ERRORS)
    def execute(self, **params: Any) -> ToolResult:
        action = str(params.get("action", "")).lower().strip().replace(" ", "_")
        value = str(params.get("value", "") or "").lower().strip()
        cfg = load_cfg_for_user()
        if action == "status":
            return _reply(describe(read_configured_status(cfg), cfg["name"]))
        writes, verify = plan_change(action, value)
        # Writes get no answer that proves delivery, so make sure the address is
        # current first (this finds the unit again if the router moved it).
        read_configured_status(cfg)
        data = b"".join(bytes([k, v]) for k, v in writes.items())
        proto.request(cfg["ip"], cfg["id"], cfg["password"], F_WRITE, data)
        device_log.append_change(LOG_FILE, "%s %s" % (action, value))
        time.sleep(VENT_READ_BACK_DELAY)
        st = read_configured_status(cfg)
        ok = verify(st)
        text = "Sent: %s %s. Read back from the unit: %s. Verified: %s" % (
            action,
            value,
            describe(st, cfg["name"]),
            "YES" if ok else "NO",
        )
        return _reply(text, ok)
