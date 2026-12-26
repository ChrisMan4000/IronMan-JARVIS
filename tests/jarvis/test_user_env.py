"""Saved user settings: the process environment first, then the Windows registry."""

from __future__ import annotations

import contextlib
from types import SimpleNamespace

import pytest

from openjarvis.tools import user_env as ue


@pytest.fixture
def registry(monkeypatch):
    """A stand-in for winreg whose user settings are the returned dict."""
    saved: dict[str, str] = {}

    def query(_key, name):
        if name not in saved:
            raise FileNotFoundError(name)
        return saved[name], 1

    monkeypatch.setattr(
        ue,
        "winreg",
        SimpleNamespace(
            HKEY_CURRENT_USER=0,
            OpenKey=lambda _root, _path: contextlib.nullcontext(),
            QueryValueEx=query,
        ),
    )
    monkeypatch.delenv("DEMO_IP", raising=False)
    return saved


def test_process_value_wins_over_the_saved_one(registry, monkeypatch):
    registry["DEMO_IP"] = " 10.0.0.2 "
    assert ue.user_env("DEMO_IP") == "10.0.0.2"
    monkeypatch.setenv("DEMO_IP", " 10.0.0.3 ")
    assert ue.user_env("DEMO_IP") == "10.0.0.3"


def test_missing_value_is_empty(registry, monkeypatch):
    assert ue.user_env("DEMO_IP") == ""
    monkeypatch.setattr(ue, "winreg", None)  # not Windows
    assert ue.user_env("DEMO_IP") == ""


@pytest.mark.parametrize(
    "text, private",
    [
        ("192.168.1.20", True),
        ("10.0.0.7", True),
        ("fd00::1", True),
        ("8.8.8.8", False),
        ("172.32.0.1", False),
        ("bridge.local", False),
        ("192.168.1.20:80", False),
        ("", False),
    ],
)
def test_is_private_ip(text, private):
    assert ue.is_private_ip(text) is private
