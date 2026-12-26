"""helper_runtime: background loops, live values and JSON files."""

from __future__ import annotations

import json
from typing import get_args

import helper_live
import helper_runtime
import pytest


def test_loop_survives_errors(monkeypatch):
    runs = []

    def flaky():
        runs.append(1)
        if len(runs) < 3:
            raise RuntimeError("source not ready")
        raise SystemExit  # stop the test loop

    monkeypatch.setattr(helper_runtime.time, "sleep", lambda s: None)
    with pytest.raises(SystemExit):
        helper_runtime.every(1, flaky)()
    assert len(runs) == 3


def test_live_stats_hand_out_copies():
    live = helper_live.LiveStats({"cpu_load": 1})
    copy = live.snapshot()
    copy["cpu_load"] = 99
    assert live.get("cpu_load") == 1
    live.set("cpu_load", 2)
    assert live.snapshot() == {"cpu_load": 2}


def test_the_first_answer_already_has_every_value():
    names = set(helper_live.LiveValues.__annotations__)
    assert set(helper_live.live.snapshot()) == names
    assert set(get_args(helper_live.LiveKey)) == names


def test_a_failed_write_keeps_the_old_json_file(tmp_path):
    path = tmp_path / "new folder" / "data.json"
    helper_runtime.write_json_atomic(path, {"a": 1})
    with pytest.raises(TypeError):
        helper_runtime.write_json_atomic(path, {"a": object()})
    assert json.loads(path.read_text("utf-8")) == {"a": 1}
