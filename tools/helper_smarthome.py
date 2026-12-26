"""Smart Home fold-out in the HUD settings (helper route /smarthome).

/smarthome?action=status                      -> one card per device
/smarthome?action=set&device=hue|sonos&ip=..  -> save the address (Windows settings)
/smarthome?action=test&device=hue|sonos       -> try to reach the device
/smarthome?action=run&device=<id>&do=<name>   -> an action of an extra card
/smarthome?action=other_add&name=..&address=..&does=..
/smarthome?action=other_del&name=..

Passwords, tokens and keys are never read out or sent to the HUD. Only HUD requests
are accepted (trusted_tool_route). An optional private module can add cards: see EXTRA.
"""

from __future__ import annotations

import logging
import os
import socket
from collections.abc import Callable
from typing import Literal, NamedTuple, NotRequired, TypedDict

import helper_other_devices as other_devices
from helper_http import Reply, trusted_tool_route
from helper_windows import CAN_SAVE_VARIABLES, open_window, write_user_variable

from openjarvis.tools import hue_bridge, jarvis_home, oxxify_vent, tado_heating
from openjarvis.tools.user_env import is_private_ip, user_env

logger = logging.getLogger(__name__)


class NetworkDevice(NamedTuple):
    """A device whose address can be typed into the HUD."""

    variable: str  # the user environment variable that holds the address
    port: int  # a port the device always answers on


NETWORK_DEVICES = {
    "hue": NetworkDevice("HUE_BRIDGE_IP", 80),
    "sonos": NetworkDevice("SONOS_IP", 1400),
}
OXXIFY_IP_FILE = jarvis_home.path("oxxify-ip.txt")  # written by install-jarvis.ps1


CardState = Literal["ok", "warn", "off"]


class CardAction(TypedDict):
    """One button of a card."""

    id: str
    label: str


class CardStatus(TypedDict):
    """One card as the HUD draws it."""

    id: str
    label: str
    state: CardState
    detail: str
    ip: NotRequired[str]
    editable: NotRequired[bool]  # the address can be typed into the HUD
    test: NotRequired[bool]  # has a TEST button
    actions: NotRequired[list[CardAction]]
    hint: NotRequired[str]


class DeviceCard(TypedDict):
    """One device in the settings: how its card looks, and what its buttons do."""

    status: Callable[[], CardStatus]
    run: NotRequired[Callable[[str], Reply]]  # action name -> answer


# Cards of the optional private module; its routes() fills this in at start.
EXTRA: dict[str, DeviceCard] = {}


# ------------------------------------------------------------------------- addresses
def is_reachable(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=1.5):
            return True
    except OSError:
        return False


def save_address(device_id: str, ip: str) -> Reply:
    device = NETWORK_DEVICES.get(device_id)
    if device is None:
        return {"ok": False, "text": "this device has no address to save here"}
    if ip and not is_private_ip(ip):
        return {
            "ok": False,
            "text": "needs a private home-network address, e.g. 192.168.1.20",
        }
    if not CAN_SAVE_VARIABLES:
        return {"ok": False, "text": "saving needs Windows"}
    before = user_env(device.variable)
    try:
        write_user_variable(device.variable, ip)
    except OSError as exc:
        logger.warning("%s not saved: %s", device.variable, exc)
        return {"ok": False, "text": "could not save: %s" % type(exc).__name__}
    if ip:
        os.environ[device.variable] = ip
    else:
        os.environ.pop(device.variable, None)
    if before and before != ip:
        # The Jarvis server still has the address it was started with.
        return {"ok": True, "text": "SAVED. Restart Jarvis to replace the old address."}
    return {"ok": True, "text": "SAVED."}


# ------------------------------------------------------------------------------- cards
def hue_card() -> CardStatus:
    ip = user_env("HUE_BRIDGE_IP")
    state: CardState
    if not ip:
        state, detail = "off", "No bridge address yet"
    elif not hue_bridge.KEY_FILE.is_file():
        state = "warn"
        detail = "Address set, not paired yet (press the bridge button, run Hue setup)"
    else:
        state, detail = "ok", "Paired"
    return {
        "id": "hue",
        "label": "PHILIPS HUE",
        "state": state,
        "detail": detail,
        "ip": ip,
        "editable": True,
        "test": True,
        "hint": "Bridge address: Hue app > Settings > Bridges, or your router list.",
    }


def sonos_card() -> CardStatus:
    ip = user_env("SONOS_IP")
    return {
        "id": "sonos",
        "label": "SONOS",
        "state": "ok" if ip else "off",
        "detail": "Controlled directly in your home network, no login"
        if ip
        else "No speaker address yet",
        "ip": ip,
        "editable": True,
        "test": True,
        "hint": "Voice commands never set the volume above 80."
        " Restart Jarvis after changing the address.",
    }


def address_from_installer() -> str:
    """The unit's address the installer found, for a unit without its password yet."""
    try:
        return OXXIFY_IP_FILE.read_text("utf-8").strip()
    except FileNotFoundError:
        return ""
    except (OSError, ValueError) as exc:
        logger.warning("%s cannot be read: %s", OXXIFY_IP_FILE, exc)
        return ""


def oxxify_card() -> CardStatus:
    state: CardState
    try:
        ip = oxxify_vent.load_cfg()["ip"]
        state, detail = "ok", "Set up"
    except FileNotFoundError:
        ip = address_from_installer()
        state = "warn" if ip else "off"
        detail = "Address known, password step missing" if ip else "Not set up"
    except (OSError, ValueError) as exc:
        logger.warning("%s cannot be read: %s", oxxify_vent.CFG_FILE, exc)
        ip = address_from_installer()
        state, detail = "warn", "Settings file damaged, set it up again"
    return {
        "id": "oxxify",
        "label": "OXXIFY VENTILATION",
        "state": state,
        "detail": detail,
        "ip": ip,
        "editable": False,
        "test": False,
        "actions": [{"id": "setup", "label": "SET UP"}],
        "hint": "SET UP finds the unit and asks for its password"
        " in a window on the PC.",
    }


def run_oxxify(action: str) -> Reply:
    if action != "setup":
        return {"ok": False, "text": "unknown action"}
    return open_window("oxxify.py", "setup")


def tado_card() -> CardStatus:
    logged_in = tado_heating.TOKEN_FILE.is_file()
    return {
        "id": "tado",
        "label": "TADO HEATING",
        "state": "ok" if logged_in else "off",
        "detail": "Logged in" if logged_in else "Not logged in",
        "actions": [{"id": "tado_login", "label": "NEW LOGIN CODE"}],
        "hint": "Opens Tado in a new tab: sign in, then approve within 5 minutes."
        " Tado allows 1000 requests a day, Jarvis reads every 15 minutes.",
    }


BUILT_IN: dict[str, DeviceCard] = {
    "hue": {"status": hue_card},
    "tado": {"status": tado_card},
    "sonos": {"status": sonos_card},
    "oxxify": {"status": oxxify_card, "run": run_oxxify},
}


def card_of(card_id: str, status: Callable[[], CardStatus]) -> CardStatus:
    """One card; a broken one must not hide the others."""
    try:
        return status()
    except Exception as exc:
        logger.exception("smart home card %s failed", card_id)
        return {
            "id": card_id,
            "label": card_id.upper(),
            "state": "warn",
            "detail": "error: %s" % type(exc).__name__,
        }


# ----------------------------------------------------------------- actions of the route
def status(_q: dict[str, str]) -> Reply:
    devices = {**BUILT_IN, **EXTRA}
    cards = [card_of(card_id, device["status"]) for card_id, device in devices.items()]
    try:
        others = other_devices.read_others()
    except (OSError, ValueError) as exc:  # the device cards still have to show
        logger.warning("%s cannot be read: %s", other_devices.OTHERS_FILE, exc)
        others = []
    return {"ok": True, "devices": cards, "others": others}


def set_address(q: dict[str, str]) -> Reply:
    return save_address(q.get("device", "")[:12], q.get("ip", "").strip()[:45])


def check_device(q: dict[str, str]) -> Reply:
    device = NETWORK_DEVICES.get(q.get("device", "")[:12])
    if device is None:
        return {"ok": False, "text": "no test for this device"}
    ip = user_env(device.variable)
    if not ip:
        return {"ok": False, "text": "NO ADDRESS SET"}
    if is_reachable(ip, device.port):
        return {"ok": True, "text": "REACHABLE"}
    return {"ok": True, "text": "NOT REACHABLE (off, or wrong address?)"}


def run_device_action(q: dict[str, str]) -> Reply:
    device = {**BUILT_IN, **EXTRA}.get(q.get("device", "")[:12])
    run = device.get("run") if device else None
    if run is None:
        return {"ok": False, "text": "unknown action"}
    return run(q.get("do", "")[:12])


ACTIONS: dict[str, Callable[[dict[str, str]], Reply]] = {
    "status": status,
    "set": set_address,
    "test": check_device,
    "run": run_device_action,
    "other_add": other_devices.add_other,
    "other_del": other_devices.remove_other,
}


def smarthome_reply(q: dict[str, str]) -> Reply:
    action = ACTIONS.get(q.get("action", ""))
    return action(q) if action else {"ok": False, "text": "refused: unknown action"}


serve_smarthome = trusted_tool_route("smart home", smarthome_reply)
