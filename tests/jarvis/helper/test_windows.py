"""Windows parts of the settings: saved variables and the setup window (faked here)."""

from __future__ import annotations

import contextlib
from types import SimpleNamespace

import helper_windows
import pytest


@pytest.fixture
def registry(monkeypatch):
    """The user variables of a pretended Windows registry."""
    saved = {"SONOS_IP": "10.0.0.7"}

    def open_key(root, path, _reserved, access):
        assert (root, path, access) == ("HKCU", "Environment", "SET")
        return contextlib.nullcontext()

    def delete(_key, name):
        if name not in saved:
            raise FileNotFoundError(name)
        del saved[name]

    fake = SimpleNamespace(
        HKEY_CURRENT_USER="HKCU",
        KEY_SET_VALUE="SET",
        REG_SZ=1,
        OpenKey=open_key,
        SetValueEx=lambda _k, name, _r, kind, value: saved.update({name: value}),
        DeleteValue=delete,
    )
    monkeypatch.setattr(helper_windows, "winreg", fake)
    return saved


def test_a_user_variable_is_saved_and_removed(registry):
    helper_windows.write_user_variable("HUE_BRIDGE_IP", "192.168.1.20")
    assert registry == {"SONOS_IP": "10.0.0.7", "HUE_BRIDGE_IP": "192.168.1.20"}
    helper_windows.write_user_variable("HUE_BRIDGE_IP", "")
    helper_windows.write_user_variable("HUE_BRIDGE_IP", "")  # already gone
    assert registry == {"SONOS_IP": "10.0.0.7"}


def test_the_setup_window_gets_every_part_quoted(monkeypatch):
    started = []
    monkeypatch.setattr(
        helper_windows,
        "subprocess",
        SimpleNamespace(
            STARTUPINFO=lambda: SimpleNamespace(dwFlags=0),
            STARTF_USESHOWWINDOW=1,
            CREATE_NEW_CONSOLE=16,
            Popen=lambda command, **options: started.append((command, options)),
        ),
    )
    monkeypatch.setattr(helper_windows, "os", SimpleNamespace(name="nt"))
    python = "C:\\Users\\O'Neil & co\\python.exe"
    monkeypatch.setattr(helper_windows, "sys", SimpleNamespace(executable=python))
    assert helper_windows.open_window("oxxify.py", "setup")["ok"]
    ((command, options),) = started
    script = str(helper_windows.REPO / "tools" / "oxxify.py")
    assert command[-2:] == [
        "-Command",
        "& 'C:\\Users\\O''Neil & co\\python.exe' '%s' 'setup'" % script,
    ]
    assert options["creationflags"] == 16
    assert options["startupinfo"].wShowWindow == 1  # visible


def test_the_setup_window_needs_windows(monkeypatch):
    monkeypatch.setattr(helper_windows, "os", SimpleNamespace(name="posix"))
    assert helper_windows.open_window("oxxify.py")["ok"] is False
