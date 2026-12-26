"""The devices the user noted down in the smart home settings: a plain list with name,
address and what it does. Jarvis does not control them."""

from __future__ import annotations

import json
import re

from helper_http import Reply
from helper_runtime import write_json_atomic

from openjarvis.tools import jarvis_home

OTHERS_FILE = jarvis_home.path("other-devices.json")
NAME_OK = re.compile(r"^[\w .\-]{1,40}$")
HOST_OK = re.compile(r"^[A-Za-z0-9.\-:]{1,80}$")


def read_others() -> list[dict[str, str]]:
    """The devices the user noted down. Raises when the file is there but damaged, so
    that a change never replaces a list that could not be read."""
    try:
        data = json.loads(OTHERS_FILE.read_text("utf-8-sig"))
    except FileNotFoundError:
        return []
    if isinstance(data, dict):  # one device, written by hand without the brackets
        data = [data]
    return [
        {
            "name": str(d.get("name", ""))[:40],
            "address": str(d.get("address", ""))[:80],
            "does": str(d.get("does", ""))[:120],
        }
        for d in data
        if isinstance(d, dict) and d.get("name")
    ]


def add_other(q: dict[str, str]) -> Reply:
    name, address = q.get("name", "").strip(), q.get("address", "").strip()
    if not NAME_OK.match(name) or (address and not HOST_OK.match(address)):
        return {
            "ok": False,
            "text": "name 1-40 letters, address like 192.168.1.40 or host name",
        }
    new = {"name": name, "address": address, "does": q.get("does", "").strip()[:120]}
    kept = [d for d in read_others() if d["name"] != name]
    write_json_atomic(OTHERS_FILE, [*kept, new])
    return {"ok": True, "text": "SAVED"}


def remove_other(q: dict[str, str]) -> Reply:
    kept = [d for d in read_others() if d["name"] != q.get("name", "")]
    write_json_atomic(OTHERS_FILE, kept)
    return {"ok": True, "text": "REMOVED"}
