"""Windows parts of the smart home settings: saving a user environment variable and
opening a setup script in its own window."""

from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path

from helper_http import Reply
from helper_runtime import program

try:
    import winreg
except ImportError:  # not Windows
    winreg = None

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[1]
CAN_SAVE_VARIABLES = winreg is not None


def write_user_variable(name: str, value: str) -> None:
    """Save a user environment variable of Windows; an empty value removes it."""
    with winreg.OpenKey(
        winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_SET_VALUE
    ) as key:
        if value:
            winreg.SetValueEx(key, name, 0, winreg.REG_SZ, value)
            return
        try:
            winreg.DeleteValue(key, name)
        except FileNotFoundError:
            logger.debug("%s was not saved, nothing to remove", name)


def open_window(script: str, *args: str) -> Reply:
    """Run tools/<script> in its own PowerShell window on this PC. For setups that ask
    for a password: it is typed only there, never in the HUD. Callers pass fixed names
    only."""
    if os.name != "nt":
        return {"ok": False, "text": "this setup needs Windows"}
    parts = [sys.executable, str(REPO / "tools" / script), *args]
    command = "& " + " ".join("'" + p.replace("'", "''") + "'" for p in parts)
    show = subprocess.STARTUPINFO()
    show.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    show.wShowWindow = 1  # the helper itself runs hidden, this window must not
    subprocess.Popen(  # noqa: S603 - fixed local script, HUD requests only
        [program("powershell.exe"), "-NoProfile", "-NoExit", "-Command", command],
        cwd=REPO,
        creationflags=subprocess.CREATE_NEW_CONSOLE,
        startupinfo=show,
        close_fds=True,
    )
    return {
        "ok": True,
        "keep": True,
        "text": "A WINDOW OPENED ON THE PC. FINISH THERE, THEN OPEN THIS MENU AGAIN.",
    }
