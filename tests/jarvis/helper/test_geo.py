"""helper_geo: the world map of the open internet connections."""

from __future__ import annotations

from types import SimpleNamespace

import helper_geo


def test_locate():
    rec = {
        "location": {"latitude": 52.5, "longitude": 13.4},
        "country": {"names": {"en": "Germany"}},
    }
    assert helper_geo.locate(rec) == {
        "lat": 52.5,
        "lon": 13.4,
        "country": "Germany",
        "city": "",
        "org": "",
    }
    assert helper_geo.locate(None) == {"bad": 1}


NETSTAT = """
  TCP    192.168.1.20:51000     140.82.112.4:443       ESTABLISHED     77
  TCP    192.168.1.20:51001     140.82.112.4:443       ESTABLISHED     88
  TCP    192.168.1.20:51002     192.168.1.50:80        ESTABLISHED     77
  TCP    127.0.0.1:8765         127.0.0.1:51003        ESTABLISHED     77
  TCP    [::1]:5173             [::1]:51004            ESTABLISHED     77
  TCP    192.168.1.20:51005     151.101.1.69:443       TIME_WAIT       0
  TCP    192.168.1.20:51006     151.101.1.70:443       ESTABLISHED
  TCP    192.168.1.20:51007     *:*                    ESTABLISHED     77
"""


def test_public_conns_skips_local_addresses():
    assert helper_geo.public_conns(NETSTAT) == [
        ("140.82.112.4", 77),
        ("140.82.112.4", 88),
        ("151.101.1.70", 0),
    ]


def test_map_counts_all_and_jarvis_connections(monkeypatch):
    world = helper_geo.ConnectionMap(db_path="missing.mmdb")
    position = {"location": {"latitude": 1.0, "longitude": 2.0}}
    known = {"140.82.112.4": position}  # the other address has no position
    monkeypatch.setattr(world, "_reader", known)
    monkeypatch.setattr(helper_geo, "scan_jarvis_pids", lambda: frozenset({77}))
    monkeypatch.setattr(
        helper_geo.subprocess, "check_output", lambda *_a, **_k: NETSTAT
    )
    live = helper_geo.live.__class__({})
    monkeypatch.setattr(helper_geo, "live", live)
    world.step()
    (dot,) = live.get("conns")
    assert (dot["ip"], dot["n"], dot["j"]) == ("140.82.112.4", 2, 1)
    assert (dot["lat"], dot["lon"]) == (1.0, 2.0)


def test_processes_are_not_scanned_on_every_step(monkeypatch):
    now, scans = [5.0], []
    monkeypatch.setattr(helper_geo.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(
        helper_geo, "scan_jarvis_pids", lambda: scans.append(1) or frozenset({7})
    )
    world = helper_geo.ConnectionMap(db_path="missing.mmdb")
    assert world.jarvis_pids() == world.jarvis_pids() == {7}
    assert len(scans) == 1
    now[0] += helper_geo.PID_REFRESH
    world.jarvis_pids()
    assert len(scans) == 2


def test_scan_finds_processes_started_from_the_jarvis_folder(monkeypatch):
    script = helper_geo.JARVIS_ROOT.upper() + "/tools/hwstats.py"
    infos = [
        {"pid": 1, "exe": "python", "cmdline": ["python", script]},
        {"pid": 2, "exe": None, "cmdline": None},  # Windows does not tell
        {"pid": 3, "exe": "notepad", "cmdline": []},
    ]
    fake = SimpleNamespace(
        process_iter=lambda _attrs: [SimpleNamespace(info=i) for i in infos]
    )
    monkeypatch.setattr(helper_geo, "psutil", fake)
    assert helper_geo.scan_jarvis_pids() == {1}
    monkeypatch.setattr(helper_geo, "psutil", None)
    assert helper_geo.scan_jarvis_pids() == frozenset()
