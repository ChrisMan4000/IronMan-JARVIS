"""Smart Home cards of the HUD settings (tools/helper_smarthome.py). No network, no registry."""

from __future__ import annotations

from pathlib import Path

import pytest

import helper_smarthome as sh


@pytest.fixture(autouse=True)
def _own_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(sh, "HOME", tmp_path)
    monkeypatch.setattr(sh, "OTHER", tmp_path / "other-devices.json")
    monkeypatch.setattr(sh, "winreg", None)
    monkeypatch.setattr(sh, "EXTRA", {})
    monkeypatch.delenv("HUE_BRIDGE_IP", raising=False)
    monkeypatch.delenv("SONOS_IP", raising=False)


def test_status_without_setup_shows_every_card_as_off() -> None:
    reply = sh._handle({"action": "status"})
    assert [d["id"] for d in reply["devices"]] == ["hue", "tado", "sonos", "oxxify"]
    assert {d["state"] for d in reply["devices"]} == {"off"}


def test_only_private_addresses_are_accepted() -> None:
    for bad in ("8.8.8.8", "example.com"):
        reply = sh._handle({"action": "set", "device": "hue", "ip": bad})
        assert not reply["ok"] and "private" in reply["text"]


def test_other_devices_are_added_and_removed() -> None:
    assert sh._handle({"action": "other_add", "name": "Lamp", "address": "192.168.1.40"})["ok"]
    assert not sh._handle({"action": "other_add", "name": "<b>", "address": ""})["ok"]
    assert [d["name"] for d in sh._others()] == ["Lamp"]
    sh._handle({"action": "other_del", "name": "Lamp"})
    assert sh._others() == []


def test_a_broken_extra_card_does_not_hide_the_others(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken() -> dict:
        raise RuntimeError("secret detail")

    monkeypatch.setattr(sh, "EXTRA", {"robot": {"status": broken}})
    cards = sh._handle({"action": "status"})["devices"]
    assert len(cards) == 5 and "secret" not in cards[-1]["detail"]


def test_oxxify_setup_opens_its_own_window(monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[tuple[str, ...]] = []
    monkeypatch.setattr(sh, "open_window", lambda *a: opened.append(a) or {"ok": True})
    assert sh._handle({"action": "run", "device": "oxxify", "do": "setup"})["ok"]
    assert not sh._handle({"action": "run", "device": "oxxify", "do": "calc.exe"})["ok"]
    assert opened == [("oxxify.py", "setup")]
