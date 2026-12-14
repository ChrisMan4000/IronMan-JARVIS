"""Smart Home fold-out in the HUD settings (helper route /smarthome).

/smarthome?action=status                      -> one card per device
/smarthome?action=set&device=hue|sonos&ip=..  -> save the address (user settings of Windows)
/smarthome?action=test&device=hue|sonos       -> try to reach the device
/smarthome?action=run&device=<id>&do=<name>   -> a device action from an optional extra module
/smarthome?action=other_add&name=..&address=..&does=..
/smarthome?action=other_del&name=..

Passwords, tokens and keys are never read out or sent to the HUD. Only HUD requests are
accepted (need_trusted). An optional private module can add cards through EXTRA.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from helper_http import Handler, need_trusted, query, send

try:  # Windows only: the user's saved environment variables
    import winreg
except ImportError:
    winreg = None

REPO = Path(__file__).resolve().parents[1]
HOME = Path.home() / ".openjarvis"
OTHER = HOME / "other-devices.json"
ENV = {"hue": "HUE_BRIDGE_IP", "sonos": "SONOS_IP"}
PORT = {"hue": 80, "sonos": 1400}
NAME_OK = re.compile(r"^[\w .\-]{1,40}$")
HOST_OK = re.compile(r"^[A-Za-z0-9.\-:]{1,80}$")

# id -> {"status": fn() -> card dict, "run": fn(action) -> {"ok":..,"text":..}}
EXTRA: dict[str, dict[str, Callable[..., Any]]] = {}


def _env(name: str) -> str:
    val = os.environ.get(name, "").strip()
    if val or winreg is None:
        return val
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            return str(winreg.QueryValueEx(key, name)[0]).strip()
    except OSError:
        return ""


def _private_ip(text: str) -> bool:
    try:
        return ipaddress.ip_address(text).is_private
    except ValueError:
        return False


def _reach(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=1.5):
            return True
    except OSError:
        return False


def _save_ip(device: str, ip: str) -> dict:
    if device not in ENV:
        return {"ok": False, "text": "this device has no address to save here"}
    if ip and not _private_ip(ip):
        return {"ok": False, "text": "needs a private home-network address, e.g. 192.168.1.20"}
    name = ENV[device]
    if winreg is None:
        return {"ok": False, "text": "saving needs Windows"}
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_SET_VALUE) as key:
            if ip:
                winreg.SetValueEx(key, name, 0, winreg.REG_SZ, ip)
            else:
                try:
                    winreg.DeleteValue(key, name)
                except OSError:
                    pass
    except OSError as exc:
        return {"ok": False, "text": "could not save: %s" % type(exc).__name__}
    if ip:
        os.environ[name] = ip
    else:
        os.environ.pop(name, None)
    return {"ok": True, "text": "SAVED. Hue works at once; restart Jarvis for Sonos." if device == "sonos" else "SAVED."}


def open_window(script: str, *args: str) -> dict:
    """Run tools/<script> in its own PowerShell window on this PC. For setups that ask for
    a password: it is typed only there, never in the HUD. Callers pass fixed names only."""
    if os.name != "nt":
        return {"ok": False, "text": "this setup needs Windows"}
    parts = [sys.executable, str(REPO / "tools" / script), *args]
    command = "& " + " ".join("'" + p.replace("'", "''") + "'" for p in parts)
    show = subprocess.STARTUPINFO()
    show.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    show.wShowWindow = 1  # the helper itself runs hidden, this window must not
    subprocess.Popen(  # noqa: S603 - fixed local script, HUD requests only
        ["powershell.exe", "-NoProfile", "-NoExit", "-Command", command],
        cwd=REPO, creationflags=subprocess.CREATE_NEW_CONSOLE, startupinfo=show, close_fds=True,
    )
    return {"ok": True, "keep": True, "text": "A WINDOW OPENED ON THE PC. FINISH THERE, THEN OPEN THIS MENU AGAIN."}


def _hue() -> dict:
    ip = _env("HUE_BRIDGE_IP")
    key = (HOME / "hue-key.txt").is_file()
    if not ip:
        state, detail = "off", "No bridge address yet"
    elif not key:
        state, detail = "warn", "Address set, not paired yet (press the bridge button, run Hue setup)"
    else:
        state, detail = "ok", "Paired"
    return {"id": "hue", "label": "PHILIPS HUE", "state": state, "detail": detail,
            "ip": ip, "editable": True, "test": True,
            "hint": "Bridge address: Hue app > Settings > Bridges, or your router list."}


def _sonos() -> dict:
    ip = _env("SONOS_IP")
    return {"id": "sonos", "label": "SONOS", "state": "ok" if ip else "off",
            "detail": "Controlled directly in your home network, no login" if ip else "No speaker address yet",
            "ip": ip, "editable": True, "test": True,
            "hint": "Voice commands never set the volume above 80. Restart Jarvis after changing the address."}


def _oxxify() -> dict:
    ip = ""
    try:
        ip = (HOME / "oxxify-ip.txt").read_text("utf-8").strip()
    except OSError:
        pass
    cfg = (HOME / "oxxify.json").is_file()
    if cfg:
        try:
            data = json.loads((HOME / "oxxify.json").read_text("utf-8"))
            ip = str(data.get("address") or data.get("ip") or data.get("host") or ip)
        except (OSError, ValueError):
            pass
    state = "ok" if cfg else ("warn" if ip else "off")
    detail = "Set up" if cfg else ("Address known, password step missing" if ip else "Not set up")
    return {"id": "oxxify", "label": "OXXIFY VENTILATION", "state": state, "detail": detail,
            "ip": ip, "editable": False, "test": False, "actions": [{"id": "setup", "label": "SET UP"}],
            "hint": "SET UP finds the unit and asks for its password in a window on the PC."}


def _tado() -> dict:
    ok = (HOME / "tado-token.json").is_file()
    return {"id": "tado", "label": "TADO HEATING", "state": "ok" if ok else "off",
            "detail": "Logged in" if ok else "Not logged in", "actions": [{"id": "tado_login", "label": "NEW LOGIN CODE"}],
            "hint": "Opens Tado in a new tab: sign in, then approve within 5 minutes. Tado allows 1000 requests a day, Jarvis reads every 15 minutes."}


def _others() -> list[dict]:
    try:
        data = json.loads(OTHER.read_text("utf-8-sig"))
    except (OSError, ValueError):
        return []
    if isinstance(data, dict):
        data = [data]
    return [{"name": str(d.get("name", ""))[:40], "address": str(d.get("address", ""))[:80], "does": str(d.get("does", ""))[:120]}
            for d in data if isinstance(d, dict) and d.get("name")]


def _write_others(items: list[dict]) -> None:
    HOME.mkdir(parents=True, exist_ok=True)
    tmp = OTHER.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, indent=2) + "\n", "utf-8")
    tmp.replace(OTHER)


def _status() -> dict:
    cards = [_hue(), _tado(), _sonos(), _oxxify()]
    for dev_id, mod in EXTRA.items():
        try:
            cards.append(mod["status"]())
        except Exception as exc:  # one broken card must not hide the others
            cards.append({"id": dev_id, "label": dev_id.upper(), "state": "warn", "detail": "error: %s" % type(exc).__name__})
    return {"ok": True, "devices": cards, "others": _others()}


def _test(device: str) -> dict:
    if device not in PORT:
        return {"ok": False, "text": "no test for this device"}
    ip = _env(ENV[device])
    if not ip:
        return {"ok": False, "text": "NO ADDRESS SET"}
    return {"ok": True, "text": "REACHABLE" if _reach(ip, PORT[device]) else "NOT REACHABLE (off, or wrong address?)"}


def _handle(q: dict[str, str]) -> dict:
    act, dev = q.get("action", ""), q.get("device", "")[:12]
    if act == "status":
        return _status()
    if act == "set":
        return _save_ip(dev, q.get("ip", "").strip()[:45])
    if act == "test":
        return _test(dev)
    if act == "run":
        if dev == "oxxify" and q.get("do") == "setup":
            return open_window("oxxify.py", "setup")
        mod = EXTRA.get(dev)
        return mod["run"](q.get("do", "")[:12]) if mod and "run" in mod else {"ok": False, "text": "unknown action"}
    if act == "other_add":
        name, addr, does = q.get("name", "").strip(), q.get("address", "").strip(), q.get("does", "").strip()[:120]
        if not NAME_OK.match(name) or (addr and not HOST_OK.match(addr)):
            return {"ok": False, "text": "name 1-40 letters, address like 192.168.1.40 or host name"}
        items = [d for d in _others() if d["name"] != name] + [{"name": name, "address": addr, "does": does}]
        _write_others(items)
        return {"ok": True, "text": "SAVED"}
    if act == "other_del":
        name = q.get("name", "")
        _write_others([d for d in _others() if d["name"] != name])
        return {"ok": True, "text": "REMOVED"}
    return {"ok": False, "text": "refused: unknown action"}


def serve_smarthome(h: Handler) -> None:
    """HUD-only. Never shows a stack trace."""
    if not need_trusted(h):
        return
    try:
        reply = _handle(query(h))
    except Exception as exc:
        reply = {"ok": False, "text": "smart home error: %s" % type(exc).__name__}
    send(h, 200, reply)
