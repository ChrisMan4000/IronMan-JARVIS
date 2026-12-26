"""The live values of the helper: everything GET / answers, and who may change it.

The sampling loops (helper_stats, helper_hardware, helper_geo, helper_models) write
single values, the HTTP threads read a copy.
"""

from __future__ import annotations

import threading
from typing import Any, Literal, TypedDict


class Co2(TypedDict):
    ppm: float
    date: str  # YYYY-MM-DD


class Ram(TypedDict):
    """MiB."""

    used: int
    total: int


class Gpu(TypedDict):
    name: str
    load: float  # percent
    temp: float
    mem_used: float  # MiB
    mem_total: float
    power: float  # watts
    fan: float | None  # percent, None for a card without its own fan


class NetSpeed(TypedDict):
    down_pct: float  # share of the line speed
    up_pct: float
    down_mbps: float
    up_mbps: float
    link_mbps: int


class Fan(TypedDict):
    name: str
    rpm: int


class Place(TypedDict, total=False):
    """Where an internet address is; only "bad" when nobody knows."""

    lat: float
    lon: float
    country: str
    city: str
    org: str
    bad: int


class MapDot(Place):
    ip: str
    n: int  # open connections
    j: int  # those that belong to Jarvis


class WebLinks(TypedDict):
    at: float
    urls: list[str]


class ToolLights(TypedDict):
    """When a search tool last ran (seconds since 1970, 0 = never)."""

    now: float
    web: float
    doc: float
    web_links: WebLinks | None


class BenchScore(TypedDict):
    accuracy: float | None  # percent
    passed: int | None
    total: int | None
    time: str | None


class LiveValues(TypedDict):
    """The answer of GET /. None: the source has not answered (yet)."""

    co2: Co2 | None
    model: str | None  # the model loaded in LM Studio
    model_gb: float | None
    conns: list[MapDot]
    cpu_load: float  # percent
    cpu_temp: float | None  # nothing measures it
    ram: Ram | None
    gpu: Gpu | None
    net: NetSpeed | None
    fans: list[Fan] | None
    tools: ToolLights | None
    bench: BenchScore | None


LiveKey = Literal[
    "co2",
    "model",
    "model_gb",
    "conns",
    "cpu_load",
    "cpu_temp",
    "ram",
    "gpu",
    "net",
    "fans",
    "tools",
    "bench",
]


class LiveStats:
    """The live values of all loops; one lock keeps a reader from seeing half an
    update."""

    def __init__(self, initial: LiveValues) -> None:
        self._lock = threading.Lock()
        self._data = initial.copy()

    def set(self, key: LiveKey, value: Any) -> None:
        with self._lock:
            self._data[key] = value

    def get(self, key: LiveKey) -> Any:
        with self._lock:
            return self._data.get(key)

    def snapshot(self) -> LiveValues:
        """A copy for one answer (values are replaced, never changed in place)."""
        with self._lock:
            return self._data.copy()


live = LiveStats(
    {
        "co2": None,
        "model": None,
        "model_gb": None,
        "conns": [],
        "cpu_load": 0,
        "cpu_temp": None,
        "ram": None,
        "gpu": None,
        "net": None,
        "fans": None,
        "tools": None,
        "bench": None,
    }
)
