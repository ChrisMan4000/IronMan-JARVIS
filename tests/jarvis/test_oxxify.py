"""Oxxify ventilation: Vento packets, change planning, rediscovery and the tool."""

from __future__ import annotations

import json

import pytest

from openjarvis.tools import oxxify_protocol as proto
from openjarvis.tools import oxxify_vent as ox


# ------------------------------------------------------------------------- protocol
def _reply(dev_id: str, func: int, data: bytes) -> bytes:
    """A unit's answer looks like a request with the answer function code."""
    return proto.build_packet(dev_id, "", func, data)


def test_packet_round_trip():
    raw = _reply(
        "UNIT42", proto.F_RESPONSE, bytes([proto.P_POWER, 1, proto.P_SPEED, 3])
    )
    assert proto.parse_packet(raw) == (
        "UNIT42",
        proto.F_RESPONSE,
        {proto.P_POWER: b"\x01", proto.P_SPEED: b"\x03"},
    )


def test_broken_packets_are_ignored():
    raw = bytearray(_reply("UNIT42", proto.F_RESPONSE, bytes([proto.P_POWER, 1])))
    raw[-1] ^= 0xFF  # wrong checksum
    assert proto.parse_packet(bytes(raw)) is None
    assert proto.parse_packet(b"\x00\x01garbage") is None
    assert proto.parse_packet(b"") is None


@pytest.mark.parametrize("body", [b"\x02\xc8abc", b"\x02\x01A\x00\x06\xff"])
def test_wrong_length_fields_are_ignored(body):
    total = sum(body)
    raw = b"\xfd\xfd" + body + bytes([total & 0xFF, total >> 8])
    assert proto.parse_packet(raw) is None


def test_decode_params_pages_sizes_and_unknowns():
    data = bytes(
        [0xFE, 3, proto.P_FILTER_LEFT, 0, 0, 90, 0xFD, 0x99, 0xFF, 0x01, 0x02, 7]
    )
    assert proto._decode_params(data) == {
        proto.P_FILTER_LEFT: b"\x00\x00Z",
        0x0102: b"\x07",
    }


class FakeSocket:
    """A UDP socket that hands out the prepared answers, then times out."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.sent = []

    def __call__(self, *_args):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return None

    def setsockopt(self, *_args):
        pass

    def settimeout(self, _seconds):
        pass

    def sendto(self, packet, address):
        self.sent.append((packet, address))

    def recvfrom(self, _size):
        if not self.answers:
            raise TimeoutError
        return self.answers.pop(0)


def ask_unit(monkeypatch, *answers):
    monkeypatch.setattr(proto.socket, "socket", FakeSocket(*answers))
    return proto.request("10.0.0.5", "UNIT42", "pw", proto.F_READ, b"\x01")


def test_request_to_one_unit(monkeypatch):
    unit = ("10.0.0.5", proto.PORT)
    on = _reply("UNIT42", proto.F_RESPONSE, bytes([proto.P_POWER, 1]))
    assert ask_unit(monkeypatch, (on, unit)) == {proto.P_POWER: b"\x01"}
    assert ask_unit(monkeypatch) is None  # silent
    assert ask_unit(monkeypatch, (b"noise", unit)) is None
    refused = _reply("UNIT42", proto.F_AUTH_FAIL, b"")
    with pytest.raises(proto.AuthError):
        ask_unit(monkeypatch, (refused, unit))


def test_discover_collects_every_unit(monkeypatch):
    def named(name, func=proto.F_RESPONSE):
        return _reply(name, func, bytes([0xFE, 6, proto.P_DEVID]) + name.encode())

    net = FakeSocket(
        (named("UNIT42"), ("10.0.0.9", proto.PORT)),
        (b"noise", ("10.0.0.3", 9)),
        (named("UNIT13", proto.F_AUTH_FAIL), ("10.0.0.4", proto.PORT)),
        (named("UNIT07"), ("10.0.0.5", proto.PORT)),
    )
    monkeypatch.setattr(proto.socket, "socket", net)
    assert proto.discover() == [("10.0.0.5", "UNIT07"), ("10.0.0.9", "UNIT42")]
    assert [address for _packet, address in net.sent] == [
        ("255.255.255.255", proto.PORT)
    ]


# ------------------------------------------------------------------------- planning
@pytest.mark.parametrize(
    "words, mode",
    [
        ("heat recovery", 1),
        ("recovery ventilation", 1),
        ("supply air", 2),
        ("ventilation", 0),
        ("turbo", None),
    ],
)
def test_mode_from_words(words, mode):
    assert ox.mode_from_words(words) == mode


@pytest.mark.parametrize(
    "action, value, writes",
    [
        ("on", "", {proto.P_POWER: 1}),
        ("speed", "speed 2", {proto.P_POWER: 1, proto.P_SPEED: 2}),
        ("mode", "supply", {proto.P_POWER: 1, proto.P_MODE: 2}),
        ("timer_off", "", {proto.P_TIMER: 0}),
        ("party", "", {proto.P_POWER: 1, proto.P_TIMER: 2}),
        ("humidity", "64 %", {proto.P_HUM_ON: 1, proto.P_HUM_SET: 60}),
    ],
)
def test_plan_change(action, value, writes):
    assert ox.plan_change(action, value)[0] == writes


@pytest.mark.parametrize(
    "action, value, error",
    [
        ("speed", "4", "Speed must be 1, 2 or 3."),
        ("mode", "turbo", "Mode must be ventilation, heat recovery or supply air."),
        ("humidity", "95", "Humidity target must be between 40 and 80 percent."),
        ("dance", "", "Unknown action."),
    ],
)
def test_plan_change_refusals(action, value, error):
    with pytest.raises(ox.InputError) as err:
        ox.plan_change(action, value)
    assert str(err.value).startswith(error)


def test_describe():
    st = _status(
        power=True,
        speed=2,
        timer="night",
        humidity=48,
        fan_rpm=900,
        filter_days_left=30,
    )
    assert ox.describe(st, "Vent") == (
        "Vent: ON, speed 2, mode heat recovery, night timer running, room humidity 48%,"
        " fan 900 rpm, filter due in 30 days"
    )
    assert ox.describe(_status(power=False)) == "Ventilation: OFF"


def _status(**changes) -> proto.VentStatus:
    st: proto.VentStatus = {
        "power": True,
        "speed": 1,
        "mode": "heat recovery",
        "timer": "off",
        "boost": False,
        "humidity": None,
        "humidity_sensor_on": False,
        "humidity_target": None,
        "fan_rpm": 0,
        "filter_days_left": None,
        "filter_due": False,
        "alarm": "none",
    }
    st.update(changes)  # type: ignore[typeddict-item]
    return st


# ------------------------------------------------------------------------- settings
@pytest.fixture
def cfg_file(tmp_path, monkeypatch):
    path = tmp_path / "oxxify.json"
    path.write_text(json.dumps({"ip": "10.0.0.5", "id": "UNIT42"}), encoding="utf-8")
    monkeypatch.setattr(ox, "CFG_FILE", str(path))
    monkeypatch.setattr(ox, "LOG_FILE", str(tmp_path / "log.txt"))
    return path


def test_load_cfg_fills_defaults(cfg_file):
    assert ox.load_cfg() == {
        "ip": "10.0.0.5",
        "id": "UNIT42",
        "password": "1111",
        "name": "Ventilation",
    }


def test_rediscovery_saves_the_new_address(cfg_file, monkeypatch):
    monkeypatch.setattr(
        proto, "discover", lambda pwd: [("10.0.0.9", "OTHER"), ("10.0.0.7", "UNIT42")]
    )
    seen = []

    def fn(ip):
        seen.append(ip)
        if ip == "10.0.0.5":
            raise OSError("no answer")
        return "ok"

    cfg = ox.load_cfg()
    assert ox.call_with_rediscovery(cfg, fn) == "ok"
    assert seen == ["10.0.0.5", "10.0.0.7"]
    assert json.loads(cfg_file.read_text())["ip"] == "10.0.0.7"


def test_rediscovery_gives_up_when_the_unit_is_gone(cfg_file, monkeypatch):
    monkeypatch.setattr(proto, "discover", lambda pwd: [])
    with pytest.raises(OSError):
        ox.call_with_rediscovery(
            ox.load_cfg(), lambda ip: (_ for _ in ()).throw(OSError("silent"))
        )


# ------------------------------------------------------------------------- the tool
class FakeUnit:
    """Stands in for proto.request: keeps parameter values and answers reads."""

    def __init__(self, ignore_writes: bool = False) -> None:
        self.params = {
            proto.P_POWER: 1,
            proto.P_SPEED: 1,
            proto.P_MODE: 1,
            proto.P_TIMER: 0,
        }
        self.ignore_writes = ignore_writes
        self.writes: list[bytes] = []

    def __call__(self, ip, dev_id, pwd, func, data, timeout=2.0):
        if func == proto.F_WRITE:
            self.writes.append(data)
            if not self.ignore_writes:
                for i in range(0, len(data), 2):
                    self.params[data[i]] = data[i + 1]
            return None
        return {k: bytes([v]) for k, v in self.params.items() if k in data}


@pytest.fixture
def unit(cfg_file, monkeypatch):
    fake = FakeUnit()
    monkeypatch.setattr(proto, "request", fake)
    monkeypatch.setattr(ox.time, "sleep", lambda _s: None)
    return fake


def test_tool_changes_and_verifies(unit):
    r = ox.OxxifyVentTool().execute(action="speed", value="3")
    assert r.success and r.content.endswith("Verified: YES")
    assert unit.writes == [bytes([proto.P_POWER, 1, proto.P_SPEED, 3])]


def test_tool_reports_unconfirmed_change_as_failure(unit):
    unit.ignore_writes = True
    r = ox.OxxifyVentTool().execute(action="off")
    assert not r.success and r.content.endswith("Verified: NO")


def test_tool_status_and_refusals(unit):
    assert (
        ox.OxxifyVentTool()
        .execute(action="status")
        .content.startswith("Ventilation: ON, speed 1")
    )
    r = ox.OxxifyVentTool().execute(action="speed", value="9")
    assert not r.success and unit.writes == []
    assert r.content == "Speed must be 1, 2 or 3."


def test_tool_without_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(ox, "CFG_FILE", str(tmp_path / "missing.json"))
    r = ox.OxxifyVentTool().execute(action="status")
    assert not r.success and "not set up yet" in r.content


def test_a_damaged_settings_file_is_named_and_logged(cfg_file, caplog):
    cfg_file.write_text("{half")
    r = ox.OxxifyVentTool().execute(action="status")
    assert not r.success and "oxxify.json) is damaged" in r.content
    assert str(cfg_file) in caplog.text


def test_tool_wrong_password(unit, monkeypatch):
    def refuse(*args, **kwargs):
        raise proto.AuthError("wrong password")

    monkeypatch.setattr(proto, "request", refuse)
    assert "refused the password" in ox.OxxifyVentTool().execute(action="on").content


@pytest.mark.parametrize("value", ["60", "60 %", "60.0", "to 60 percent"])
def test_humidity_takes_the_first_number(value):
    assert ox.plan_change("humidity", value)[0][proto.P_HUM_SET] == 60


@pytest.mark.parametrize("action, value", [("mode", "supply"), ("night", "")])
def test_a_unit_that_stayed_off_is_not_reported_as_done(action, value):
    _writes, verified = ox.plan_change(action, value)
    state = {"mode": "supply air", "timer": "night", "power": True}
    assert verified(state)
    assert not verified({**state, "power": False})
