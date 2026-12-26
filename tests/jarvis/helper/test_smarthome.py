"""helper_smarthome: the smart home cards. No network, no Windows settings."""

from __future__ import annotations

from pathlib import Path

import helper_other_devices as others_list
import helper_smarthome as sh
import pytest

from openjarvis.tools import hue_bridge, oxxify_vent, tado_heating, user_env

from .fake_request import HUD, FakeRequest


@pytest.fixture(autouse=True)
def home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(others_list, "OTHERS_FILE", tmp_path / "other-devices.json")
    monkeypatch.setattr(sh, "OXXIFY_IP_FILE", tmp_path / "oxxify-ip.txt")
    monkeypatch.setattr(hue_bridge, "KEY_FILE", tmp_path / "hue-key.txt")
    monkeypatch.setattr(oxxify_vent, "CFG_FILE", str(tmp_path / "oxxify.json"))
    monkeypatch.setattr(tado_heating, "TOKEN_FILE", tmp_path / "tado-token.json")
    monkeypatch.setattr(sh, "CAN_SAVE_VARIABLES", False)
    monkeypatch.setattr(user_env, "winreg", None)
    monkeypatch.setattr(sh, "EXTRA", {})
    monkeypatch.setenv("HUE_BRIDGE_IP", "")
    monkeypatch.setenv("SONOS_IP", "")
    return tmp_path


@pytest.fixture
def saved(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """Pretend to be on Windows; the "registry" is this dict."""
    variables: dict[str, str] = {}
    monkeypatch.setattr(sh, "CAN_SAVE_VARIABLES", True)
    monkeypatch.setattr(sh, "write_user_variable", variables.__setitem__)
    return variables


def cards() -> dict[str, dict]:
    return {c["id"]: c for c in sh.smarthome_reply({"action": "status"})["devices"]}


def test_status_without_setup_shows_every_card_as_off() -> None:
    assert list(cards()) == ["hue", "tado", "sonos", "oxxify"]
    assert {c["state"] for c in cards().values()} == {"off"}


def test_hue_and_tado_cards_follow_the_files_of_their_tools(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HUE_BRIDGE_IP", "192.168.1.20")
    assert cards()["hue"]["state"] == "warn"  # not paired
    (home / "hue-key.txt").write_text("key")
    (home / "tado-token.json").write_text("{}")
    assert cards()["hue"]["state"] == cards()["tado"]["state"] == "ok"
    assert "key" not in str(cards()["hue"].values())


def test_oxxify_card(home: Path) -> None:
    (home / "oxxify-ip.txt").write_text("192.168.1.30\n")
    card = cards()["oxxify"]
    assert (card["state"], card["ip"]) == ("warn", "192.168.1.30")
    (home / "oxxify.json").write_text(
        '{"ip": "192.168.1.31", "id": "X", "password": "s3cret"}'
    )
    card = cards()["oxxify"]
    assert (card["state"], card["ip"]) == ("ok", "192.168.1.31")
    assert "s3cret" not in str(card)
    (home / "oxxify.json").write_text("{half")
    card = cards()["oxxify"]
    assert card["state"] == "warn" and "damaged" in card["detail"]


@pytest.mark.parametrize("bad", ["8.8.8.8", "example.com"])
def test_only_private_addresses_are_accepted(bad: str, saved: dict[str, str]) -> None:
    reply = sh.smarthome_reply({"action": "set", "device": "hue", "ip": bad})
    assert not reply["ok"] and "private" in reply["text"]
    assert saved == {}


@pytest.mark.parametrize("device", ["hue", "sonos"])
def test_restart_is_only_asked_for_when_an_address_is_replaced(
    device: str, saved: dict[str, str]
) -> None:
    def save(ip: str) -> str:
        return sh.smarthome_reply({"action": "set", "device": device, "ip": ip})["text"]

    assert save("192.168.1.20") == "SAVED."
    assert save("192.168.1.20") == "SAVED."
    assert "Restart Jarvis" in save("192.168.1.21")
    assert saved == {sh.NETWORK_DEVICES[device].variable: "192.168.1.21"}
    assert cards()[device]["ip"] == "192.168.1.21"


def test_device_check(monkeypatch: pytest.MonkeyPatch) -> None:
    ask = {"action": "test", "device": "sonos"}
    assert sh.smarthome_reply(ask)["text"] == "NO ADDRESS SET"
    monkeypatch.setenv("SONOS_IP", "192.168.1.22")
    tried = []
    monkeypatch.setattr(sh, "is_reachable", lambda *a: tried.append(a) or True)
    assert sh.smarthome_reply(ask)["text"] == "REACHABLE"
    assert tried == [("192.168.1.22", 1400)]


def test_other_devices_are_added_and_removed() -> None:
    def add(name: str, address: str) -> bool:
        q = {"action": "other_add", "name": name, "address": address}
        return sh.smarthome_reply(q)["ok"]

    assert add("Lamp", "192.168.1.40")
    assert not add("<b>", "")
    assert [d["name"] for d in others_list.read_others()] == ["Lamp"]
    sh.smarthome_reply({"action": "other_del", "name": "Lamp"})
    assert others_list.read_others() == []


def test_a_damaged_device_list_is_not_overwritten(home: Path) -> None:
    others = home / "other-devices.json"
    others.write_text('[{"name": "Lamp"},')
    assert sh.smarthome_reply({"action": "status"})["others"] == []
    h = FakeRequest("/smarthome?action=other_add&name=Fan", origin=HUD)
    sh.serve_smarthome(h)
    assert h.json()["ok"] is False
    assert others.read_text() == '[{"name": "Lamp"},'


def test_only_the_hud_may_ask() -> None:
    h = FakeRequest("/smarthome?action=status", origin="http://evil.example")
    sh.serve_smarthome(h)
    assert h.code == 403


def test_a_broken_extra_card_does_not_hide_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken() -> dict:
        raise RuntimeError("secret detail")

    monkeypatch.setattr(sh, "EXTRA", {"robot": {"status": broken}})
    assert len(cards()) == 5 and "secret" not in cards()["robot"]["detail"]


def test_a_broken_built_in_card_does_not_hide_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(_name: str) -> str:
        raise RuntimeError("registry")

    monkeypatch.setattr(sh, "user_env", broken)
    assert cards()["hue"]["state"] == "warn" and cards()["tado"]["state"] == "off"


def test_device_actions(monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[tuple[str, ...]] = []
    monkeypatch.setattr(sh, "open_window", lambda *a: opened.append(a) or {"ok": True})
    robot = {"status": dict, "run": lambda action: {"ok": True, "text": action}}
    monkeypatch.setattr(sh, "EXTRA", {"robot": robot, "aircon": {"status": dict}})

    def run(device: str, do: str) -> dict:
        return sh.smarthome_reply({"action": "run", "device": device, "do": do})

    assert run("oxxify", "setup")["ok"]
    assert not run("oxxify", "calc.exe")["ok"]
    assert opened == [("oxxify.py", "setup")]
    assert run("robot", "clean")["text"] == "clean"
    assert not run("aircon", "on")["ok"]  # a card without actions
