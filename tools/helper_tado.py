"""Tado login from the HUD settings (helper route /tadosetup).

/tadosetup?action=start  -> new device code; answers with the Tado login link
/tadosetup?action=status -> logged in / waiting / failed

The old login file is kept aside and put back if the new login is not approved.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from helper_http import Handler, need_trusted, query, send

from openjarvis.tools.tado_heating import TOKEN_FILE

TOKEN = Path(TOKEN_FILE)
OLD = Path(str(TOKEN) + ".old")
SCRIPT = Path(__file__).with_name("tado_login.py")
LOG = Path(tempfile.gettempdir()) / "jarvis-tado-setup.txt"
LINK = re.compile(r"https://[^\s\"'<>]*tado\.com[^\s\"'<>]*user_code[^\s\"'<>]*")
LOGIN_SECONDS = 330  # a device code lives about 5 minutes

_lock = threading.Lock()
_proc: subprocess.Popen | None = None
_failed = False


def _watch(proc: subprocess.Popen) -> None:
    """Wait for the login to end, then keep the new token or put the old one back."""
    global _proc, _failed
    try:
        proc.wait(timeout=LOGIN_SECONDS)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    with _lock:
        if proc is not _proc:  # a newer code replaced this one
            return
        _failed = not (proc.returncode == 0 and TOKEN.is_file())
        if not _failed:
            OLD.unlink(missing_ok=True)
        elif OLD.is_file():
            OLD.replace(TOKEN)
        _proc = None


def _start() -> dict:
    global _proc, _failed
    with _lock:
        if _proc is not None:
            _proc.kill()
            _proc.wait()
        if TOKEN.is_file():
            TOKEN.replace(OLD)
        with LOG.open("wb") as out:
            _proc = subprocess.Popen(  # noqa: S603 - fixed local script
                [sys.executable, "-u", str(SCRIPT)],
                env={**os.environ, "JARVIS_TADO_NO_BROWSER": "1"},
                stdout=out,
                stderr=subprocess.STDOUT,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        proc, _failed = _proc, False
    threading.Thread(target=_watch, args=(proc,), daemon=True).start()
    for _ in range(40):
        found = LINK.search(LOG.read_text(errors="replace"))
        if found:
            return {"ok": True, "url": found.group(0).rstrip(".,)")}
        if proc.poll() is not None:
            break
        time.sleep(0.5)
    proc.kill()
    return {"ok": False, "text": "Tado gave no login link. Try again later."}


def _status() -> dict:
    if _proc is not None:
        return {"ok": True, "state": "waiting"}
    if _failed:
        return {"ok": True, "state": "failed"}
    return {"ok": True, "state": "logged_in" if TOKEN.is_file() else "none"}


def serve_tado_setup(h: Handler) -> None:
    """HUD-only: start a new Tado login or ask how it is going."""
    if not need_trusted(h):
        return
    start = query(h).get("action") == "start"
    try:
        reply = _start() if start else _status()
    except Exception as exc:  # the HUD must never see a stack trace
        reply = {"ok": False, "text": "tado setup error: %s" % type(exc).__name__}
    send(h, 200, reply)
