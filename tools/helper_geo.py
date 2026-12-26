"""World map of the hardware helper: where this PC's open internet connections go.

Every 5 seconds netstat lists the established TCP connections; each new public
address is looked up once in the offline DB-IP database next to this file (no
data leaves this PC). The result is live["conns"] (helper_live).
"""

from __future__ import annotations

import ipaddress
import logging
import subprocess  # nosec B404 - only netstat, by full path
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any

from helper_live import MapDot, Place, live
from helper_runtime import every, program

try:  # optional: without it the map simply shows no dots
    import maxminddb
except ImportError:
    maxminddb = None
try:  # optional: without it no dot is marked as a connection of Jarvis itself
    import psutil
except ImportError:
    psutil = None

logger = logging.getLogger(__name__)

GEO_DB = Path(__file__).absolute().with_name("dbip.mmdb")
CONN_EVERY = 5  # seconds between connection checks
PID_REFRESH = 10  # seconds between process scans
JARVIS_ROOT = str(Path(__file__).absolute().parents[1]).lower()


def is_public(address: str) -> bool:
    """True for an internet address (not this PC, not the home network)."""
    try:
        a = ipaddress.ip_address(address)
    except ValueError:
        return False
    return not (a.is_private or a.is_loopback or a.is_link_local or a.is_multicast)


def public_conns(netstat_output: str) -> list[tuple[str, int]]:
    """(public IP, owning process id) of every established TCP line of `netstat -o`.

    Lines without a process id give id 0.
    """
    conns = []
    for line in netstat_output.splitlines():
        p = line.split()
        if len(p) < 4 or p[0] != "TCP" or p[3] != "ESTABLISHED":
            continue
        ip = p[2].rsplit(":", 1)[0].strip("[]")
        if is_public(ip):
            conns.append((ip, int(p[4]) if len(p) > 4 and p[4].isdigit() else 0))
    return conns


def scan_jarvis_pids() -> frozenset[int]:
    """Process ids that run from the Jarvis folder (server, helper, wake word, Vite).

    Looks at every process, which is slow. Empty when psutil is not installed.
    """
    if psutil is None:
        return frozenset()
    pids = set()
    for proc in psutil.process_iter(["pid", "exe", "cmdline"]):
        # psutil gives None for what Windows does not let us read
        started_as = [proc.info["exe"] or "", *(proc.info["cmdline"] or [])]
        if JARVIS_ROOT in " ".join(started_as).lower():
            pids.add(proc.info["pid"])
    return frozenset(pids)


def locate(record: dict[str, Any] | None) -> Place:
    """Map entry from one location record ({"bad": 1} when it has no position)."""
    r = record or {}
    loc = r.get("location") or {}
    if "latitude" not in loc or "longitude" not in loc:
        return {"bad": 1}
    return {
        "lat": loc["latitude"],
        "lon": loc["longitude"],
        "country": (r.get("country") or {}).get("names", {}).get("en", ""),
        "city": (r.get("city") or {}).get("names", {}).get("en", ""),
        "org": "",
    }


class ConnectionMap:
    """The world map: every address seen so far with its location (looked up once,
    kept for the run), and which processes belong to Jarvis."""

    def __init__(self, db_path: Path = GEO_DB) -> None:
        self.places: dict[str, Place] = {}
        self._pids: frozenset[int] = frozenset()
        self._pids_at: float | None = None
        self._reader: Any = None
        if maxminddb is None:
            logger.debug("maxminddb not installed: the world map shows no dots")
            return
        try:
            self._reader = maxminddb.open_database(str(db_path))
        except (OSError, ValueError) as exc:
            logger.debug("no location database, the map shows no dots: %s", exc)

    def look_up(self, ips: list[str]) -> None:
        for ip in ips:
            try:
                record = self._reader.get(ip) if self._reader else None
            except ValueError:  # not an address the database understands
                record = None
            self.places[ip] = locate(record)

    def jarvis_pids(self) -> frozenset[int]:
        """The processes of Jarvis, scanned at most every PID_REFRESH seconds."""
        now = time.monotonic()
        if self._pids_at is None or now - self._pids_at >= PID_REFRESH:
            self._pids, self._pids_at = scan_jarvis_pids(), now
        return self._pids

    def map_dots(self, total: dict[str, int], jarvis: dict[str, int]) -> list[MapDot]:
        """One dot per located address: all its connections (n), those of Jarvis (j)."""
        return [
            {"ip": ip, "n": n, **self.places[ip], "j": jarvis.get(ip, 0)}
            for ip, n in total.items()
            if "lat" in self.places.get(ip, {})
        ]

    def step(self) -> None:
        """Refresh the connection list for the map."""
        output = subprocess.check_output(  # nosec B603 - fixed program and arguments
            [program("netstat"), "-n", "-o", "-p", "tcp"], text=True, timeout=8
        )
        conns = public_conns(output)
        pids = self.jarvis_pids()
        total = Counter(ip for ip, _pid in conns)
        jarvis = Counter(ip for ip, pid in conns if pid in pids)
        self.look_up([ip for ip in total if ip not in self.places])
        live.set("conns", self.map_dots(total, jarvis))


def start() -> None:
    """Start the connection loop in the background."""
    step = ConnectionMap().step
    threading.Thread(target=every(CONN_EVERY, step), daemon=True).start()
