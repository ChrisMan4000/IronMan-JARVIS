"""Tado login from the HUD settings (helper route /tadosetup).

/tadosetup?action=start  -> new device code; answers with the Tado login link
/tadosetup?action=status -> logged in / waiting / failed

The old login file is kept aside and put back if the new login is not approved.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from helper_http import Reply, trusted_tool_route

from openjarvis.tools import tado_heating

# tado_login.py prints its link after this word; login_link() reads it from the output.
LINK_PREFIX = "LOGIN_URL "
SCRIPT = Path(__file__).with_name("tado_login.py")
LOG = Path(tempfile.gettempdir()) / "jarvis-tado-setup.txt"
LOGIN_SECONDS = 330  # a device code lives about 5 minutes
KILL_SECONDS = 10  # Windows ends a killed process almost at once
LINK_TRIES = 40  # how often to look for the login link ...
LINK_DELAY = 0.5  # ... and the seconds between two looks


def login_link(output: str) -> str | None:
    """The login link in the output of tado_login.py, once its line is complete."""
    for line in output.splitlines(keepends=True):
        if line.startswith(LINK_PREFIX) and line.endswith("\n"):
            return line.removeprefix(LINK_PREFIX).strip()
    return None


class TadoLogin:
    """At most one running tado_login.py, and the login file it replaces."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._running: subprocess.Popen[bytes] | None = None
        self._failed = False

    @property
    def _token(self) -> Path:
        """The login file of the Tado tool."""
        return Path(tado_heating.TOKEN_FILE)

    @property
    def _old_token(self) -> Path:
        return self._token.with_name(self._token.name + ".old")

    def _restore_token(self) -> None:
        if self._old_token.is_file():
            self._old_token.replace(self._token)

    def _launch(self) -> subprocess.Popen[bytes]:
        """Move the login file aside and start tado_login.py; it is put back when the
        start fails, because then no login follows that could replace it."""
        if self._token.is_file():
            self._token.replace(self._old_token)
        try:
            with LOG.open("wb") as out:
                return subprocess.Popen(  # noqa: S603 - fixed local script
                    [sys.executable, "-u", str(SCRIPT)],
                    env={**os.environ, "JARVIS_TADO_NO_BROWSER": "1"},
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
        except Exception:
            self._restore_token()
            raise

    def _finish(self, proc: subprocess.Popen[bytes]) -> None:
        """Wait for the login to end; keep the new token or put the old one back."""
        try:
            proc.wait(timeout=LOGIN_SECONDS)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        with self._lock:
            if proc is not self._running:  # a newer code replaced this one
                return
            self._running = None
            self._failed = not (proc.returncode == 0 and self._token.is_file())
            if self._failed:
                self._restore_token()
            else:
                self._old_token.unlink(missing_ok=True)

    def start(self) -> Reply:
        with self._lock:
            if self._running is not None:
                self._running.kill()
                self._running.wait(timeout=KILL_SECONDS)
                self._running = None
            self._failed = True  # until the new login runs
            proc = self._launch()
            self._running, self._failed = proc, False
        threading.Thread(target=self._finish, args=(proc,), daemon=True).start()
        for _ in range(LINK_TRIES):
            link = login_link(LOG.read_text(errors="replace"))
            if link:
                return {"ok": True, "url": link}
            if proc.poll() is not None:
                break
            time.sleep(LINK_DELAY)
        proc.kill()
        return {"ok": False, "text": "Tado gave no login link. Try again later."}

    def status(self) -> Reply:
        with self._lock:
            if self._running is not None:
                state = "waiting"
            elif self._failed:
                state = "failed"
            else:
                state = "logged_in" if self._token.is_file() else "none"
        return {"ok": True, "state": state}


login = TadoLogin()


def tado_setup_reply(q: dict[str, str]) -> Reply:
    return login.start() if q.get("action") == "start" else login.status()


serve_tado_setup = trusted_tool_route("tado setup", tado_setup_reply)
