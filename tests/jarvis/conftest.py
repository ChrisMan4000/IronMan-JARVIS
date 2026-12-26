"""Fixtures for the Jarvis smart-home tools: a fake Hue bridge, no network."""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from openjarvis.tools import hue_bridge, rag_cache

# The scripts in tools/ are no package: the tests import them by their file name.
TOOLS = Path(__file__).resolve().parents[2] / "tools"
for folder in (str(TOOLS), str(TOOLS / "npu")):
    if folder not in sys.path:
        sys.path.append(folder)

GROUPS = {
    "1": {
        "type": "Room",
        "name": "Sleep",
        "lights": ["1", "2"],
        "state": {"any_on": False},
    },
    "4": {
        "type": "Room",
        "name": "Office",
        "lights": ["12"],
        "state": {"any_on": False},
    },
    "5": {
        "type": "Room",
        "name": "Hallway",
        "lights": ["14"],
        "state": {"any_on": True},
    },
    "10": {
        "type": "Room",
        "name": "Kitchen",
        "lights": ["16", "17"],
        "state": {"any_on": False},
    },
    "7": {
        "type": "Zone",
        "name": "Kitchen I",
        "lights": ["16"],
        "state": {"any_on": False},
    },
}
LIGHTS = {
    "1": {
        "name": "Bed 1 ct",
        "state": {"on": False, "reachable": True, "bri": 254, "ct": 366},
    },
    "2": {
        "name": "Bed 4 ct",
        "state": {"on": False, "reachable": False, "bri": 254, "ct": 366},
    },
    "12": {
        "name": "Hue Color Desk",
        "state": {
            "on": False,
            "reachable": True,
            "bri": 127,
            "xy": [0.3, 0.3],
            "ct": 300,
            "colormode": "xy",
        },
    },
    "14": {
        "name": "Hue filament",
        "state": {"on": True, "reachable": True, "bri": 200},
    },
    "16": {
        "name": "Kitchen white",
        "state": {"on": False, "reachable": True, "bri": 254},
    },
    "17": {
        "name": "Kitchen strip",
        "state": {
            "on": False,
            "reachable": True,
            "bri": 254,
            "xy": [0.4, 0.4],
            "colormode": "xy",
        },
    },
}


class FakeBridge:
    """Answers hue_bridge.request like a v1 bridge and applies PUTs to its own state."""

    def __init__(self) -> None:
        self.groups = copy.deepcopy(GROUPS)
        self.lights = copy.deepcopy(LIGHTS)
        self.puts: list[tuple[str, dict[str, Any]]] = []

    def __call__(self, path: str, body: dict[str, Any] | None = None) -> Any:
        parts = path.strip("/").split("/")
        if body is not None:
            self.puts.append((path, body))
            if parts[0] == "groups":
                for lid in self.groups[parts[1]]["lights"]:
                    if self.lights[lid]["state"]["reachable"]:
                        self.lights[lid]["state"].update(body)
                self._refresh_any_on()
            else:
                self.lights[parts[1]]["state"].update(body)
            return [{"success": {"/%s/%s" % (path, k): v}} for k, v in body.items()]
        table = self.groups if parts[0] == "groups" else self.lights
        return copy.deepcopy(table[parts[1]] if len(parts) > 1 else table)

    def _refresh_any_on(self) -> None:
        for g in self.groups.values():
            g["state"]["any_on"] = any(
                self.lights[lid]["state"]["on"] for lid in g["lights"]
            )


@pytest.fixture
def bridge(monkeypatch: pytest.MonkeyPatch) -> FakeBridge:
    fake = FakeBridge()
    monkeypatch.setattr(hue_bridge, "request", fake)
    monkeypatch.setattr(hue_bridge.time, "sleep", lambda _s: None)
    monkeypatch.setattr(hue_bridge, "LOG_FILE", "/nonexistent-dir/hue-log.txt")
    return fake


LIBRARY = [
    ("Climate report.pdf", 0, "Sea levels rise as the climate warms.", [1.0, 0.0, 0.0]),
    ("Climate report.pdf", 1, "Glaciers melt faster each decade.", [0.8, 0.6, 0.0]),
    ("Cookbook.pdf", 0, "Bake the bread at 220 degrees.", [0.0, 0.0, 1.0]),
]


@pytest.fixture
def library(tmp_path, monkeypatch):
    """A Big RAG folder with one shard, and an empty cache folder."""
    np = pytest.importorskip("numpy")
    src, out = tmp_path / "Big-RAG", tmp_path / "Big-RAG-cache"
    shard = src / "shard_000"
    shard.mkdir(parents=True)
    items = [
        {
            "vector": v,
            "metadata": {
                "text": t,
                "fileName": f,
                "filePath": "C:/docs/" + f,
                "chunkIndex": c,
            },
        }
        for f, c, t, v in LIBRARY
    ]
    (shard / "index.json").write_text(json.dumps({"items": items}), encoding="utf-8")
    monkeypatch.setattr(rag_cache, "SRC", str(src))
    monkeypatch.setattr(rag_cache, "OUT", str(out))
    rag_cache._loaded.forget()
    monkeypatch.setattr(
        rag_cache,
        "embed_query",
        lambda text, timeout=60.0: np.array([1.0, 0.0, 0.0], dtype=np.float32),
    )
    return shard


@pytest.fixture
def empty_library(tmp_path, monkeypatch):
    """No Big RAG index, so nothing is cached either."""
    monkeypatch.setattr(rag_cache, "SRC", str(tmp_path / "none"))
    monkeypatch.setattr(rag_cache, "OUT", str(tmp_path / "cache"))
    rag_cache._loaded.forget()
