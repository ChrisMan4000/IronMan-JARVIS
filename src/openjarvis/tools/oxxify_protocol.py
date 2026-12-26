"""The Blauberg Vento UDP protocol of the Oxxify smart 50 units (local Wi-Fi only).

Packets, discovery and the status read. The Jarvis tool on top of it (settings,
plain-language changes, read-back) is oxxify_vent.py.
"""

from __future__ import annotations

import socket
from typing import NamedTuple, TypedDict

PORT = 4000
DEFAULT_ID = "DEFAULT_DEVICEID"
DEFAULT_PASSWORD = "1111"  # factory default of the Oxxify / impruf app

# Vento function codes (first byte after the password) and parameter numbers.
F_READ, F_WRITE, F_RESPONSE, F_AUTH_FAIL = 0x01, 0x02, 0x06, 0x07
P_POWER, P_SPEED, P_BOOST, P_TIMER = 0x01, 0x02, 0x06, 0x07
P_HUM_ON, P_HUM_SET, P_HUM = 0x0F, 0x19, 0x25
P_MANUAL, P_FAN1, P_FAN2 = 0x44, 0x4A, 0x4B
P_FILTER_LEFT, P_DEVID, P_ALARM, P_FILTER_DUE, P_MODE = 0x64, 0x7C, 0x83, 0x88, 0xB7
STATUS_PARAMS = bytes(
    [
        P_POWER,
        P_SPEED,
        P_BOOST,
        P_TIMER,
        P_HUM_ON,
        P_HUM_SET,
        P_HUM,
        P_MANUAL,
        P_FAN1,
        P_FAN2,
        P_FILTER_LEFT,
        P_ALARM,
        P_FILTER_DUE,
        P_MODE,
    ]
)

MODES = {0: "ventilation", 1: "heat recovery", 2: "supply air"}
TIMERS = {0: "off", 1: "night", 2: "party"}
ALARMS = {0: "none", 1: "alarm", 2: "warning"}

Params = dict[int, bytes]  # parameter number -> value bytes


class Packet(NamedTuple):
    """One answer of a unit."""

    device_id: str
    function: int
    params: Params


class AuthError(Exception):
    """The unit answered, but refused the password."""


class VentStatus(TypedDict):
    power: bool
    speed: int  # 1-3, 255 = manual
    mode: str
    timer: str
    boost: bool
    humidity: int | None
    humidity_sensor_on: bool
    humidity_target: int | None
    fan_rpm: int
    filter_days_left: int | None
    filter_due: bool
    alarm: str


# ---------------------------------------------------------------------------- protocol
def build_packet(dev_id: str, pwd: str, func: int, data: bytes) -> bytes:
    """One Vento request: header, device id, password, function, data, checksum."""
    body = (
        bytes([0x02, len(dev_id)])
        + dev_id.encode()
        + bytes([len(pwd)])
        + pwd.encode()
        + bytes([func])
        + data
    )
    checksum = sum(body) & 0xFFFF
    return b"\xfd\xfd" + body + bytes([checksum & 0xFF, checksum >> 8])


def _decode_params(data: bytes) -> Params:
    """Parameter block -> {param: value bytes} (0xFF page, 0xFE size, 0xFD skip)."""
    out: Params = {}
    i, page, size = 0, 0, 1
    while i < len(data):
        b = data[i]
        if b == 0xFF:  # next parameters are on another page
            page = data[i + 1] << 8
            i += 2
        elif b == 0xFE:  # next value is longer than one byte
            size = data[i + 1]
            i += 2
        elif b == 0xFD:  # the unit does not know this parameter
            i += 2
        else:
            out[page | b] = data[i + 1 : i + 1 + size]
            i += 1 + size
            size = 1
    return out


def parse_packet(raw: bytes) -> Packet | None:
    """The answer in these bytes, or None for a broken or foreign one."""
    if len(raw) < 8 or raw[0] != 0xFD or raw[1] != 0xFD:
        return None
    if (sum(raw[2:-2]) & 0xFFFF) != raw[-2] | (raw[-1] << 8):
        return None
    try:
        i = 3
        n = raw[i]
        dev_id = raw[i + 1 : i + 1 + n].decode(errors="replace")
        i += 1 + n
        i += 1 + raw[i]  # skip the password echo
        func = raw[i]
        return Packet(dev_id, func, _decode_params(raw[i + 1 : -2]))
    except IndexError:  # a length field points past the end
        return None


def probe(
    ip: str, dev_id: str, pwd: str, func: int, data: bytes, timeout: float = 2.0
) -> bytes | None:
    """Send one request and return the raw answer, or None if the unit stays silent."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.sendto(build_packet(dev_id, pwd, func, data), (ip, PORT))
        try:
            return s.recvfrom(1024)[0]
        except socket.timeout:
            return None


def request(
    ip: str, dev_id: str, pwd: str, func: int, data: bytes, timeout: float = 2.0
) -> Params | None:
    """Send one request to one unit; None when it stays silent or sends no values.

    Raises AuthError when the unit refuses the password.
    """
    raw = probe(ip, dev_id, pwd, func, data, timeout)
    answer = parse_packet(raw) if raw else None
    if answer is None:
        return None
    if answer.function == F_AUTH_FAIL:
        raise AuthError("wrong password")
    return answer.params if answer.function == F_RESPONSE else None


def discover(
    pwd: str = DEFAULT_PASSWORD, timeout: float = 3.0
) -> list[tuple[str, str]]:
    """Units on the home network: [(ip, device_id)]. Asks all of them at once and
    collects answers until none comes for `timeout` seconds."""
    found = {}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        s.settimeout(timeout)
        ask = build_packet(DEFAULT_ID, pwd, F_READ, bytes([P_DEVID]))
        s.sendto(ask, ("255.255.255.255", PORT))
        while True:
            try:
                raw, addr = s.recvfrom(1024)
            except socket.timeout:
                break
            answer = parse_packet(raw)
            if answer and answer.function == F_RESPONSE:
                name = answer.params.get(P_DEVID, b"")
                did = name.decode(errors="replace").strip("\x00")
                if did:
                    found[addr[0]] = did
    return sorted(found.items())


def _le_int(b: bytes | None) -> int:
    return int.from_bytes(b, "little") if b else 0


def _read_params(ip: str, dev_id: str, pwd: str) -> Params:
    answer = request(ip, dev_id, pwd, F_READ, STATUS_PARAMS, timeout=1.0)
    if answer is not None:
        return answer
    # Some units stay silent when one asked number is unknown to them: ask one by one.
    params: Params = {}
    for k in STATUS_PARAMS:
        params.update(request(ip, dev_id, pwd, F_READ, bytes([k]), timeout=0.6) or {})
    if P_POWER not in params:
        raise OSError("no answer")
    return params


def read_status(ip: str, dev_id: str, pwd: str) -> VentStatus:
    """What the unit is doing now. Raises OSError when it does not answer."""
    p = _read_params(ip, dev_id, pwd)
    filter_left = p.get(P_FILTER_LEFT, b"")
    return {
        "power": _le_int(p.get(P_POWER)) == 1,
        "speed": _le_int(p.get(P_SPEED)),
        "mode": MODES.get(_le_int(p.get(P_MODE)), "unknown"),
        "timer": TIMERS.get(_le_int(p.get(P_TIMER)), "unknown"),
        "boost": _le_int(p.get(P_BOOST)) == 1,
        "humidity": _le_int(p.get(P_HUM)) if P_HUM in p else None,
        "humidity_sensor_on": _le_int(p.get(P_HUM_ON)) == 1,
        "humidity_target": _le_int(p.get(P_HUM_SET)) if P_HUM_SET in p else None,
        "fan_rpm": max(_le_int(p.get(P_FAN1)), _le_int(p.get(P_FAN2))),
        "filter_days_left": filter_left[2] if len(filter_left) >= 3 else None,
        "filter_due": _le_int(p.get(P_FILTER_DUE)) == 1,
        "alarm": ALARMS.get(_le_int(p.get(P_ALARM)), "unknown"),
    }
