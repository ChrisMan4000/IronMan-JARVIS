"""helper_stats: CO2, tool lights and the benchmark result."""

from __future__ import annotations

import json

import helper_stats
import pytest


def test_latest_co2_skips_missing_weeks():
    text = (
        "# header\n2026 10 18 2026.79 424.10 7\n"
        "2026 10 25 2026.81 -999.99 0\nshort line\n"
    )
    assert helper_stats.latest_co2(text) == {"ppm": 424.10, "date": "2026-10-18"}
    assert helper_stats.latest_co2("# only comments\n") is None


@pytest.fixture
def live(monkeypatch):
    fresh = helper_stats.live.__class__({})
    monkeypatch.setattr(helper_stats, "live", fresh)
    return fresh


def test_co2_comes_from_the_mirror_when_noaa_is_down(monkeypatch):
    asked = []

    class Page:
        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return None

        def read(self):
            return b"2026 10 18 2026.79 424.10 7"

    def urlopen(req, timeout):
        asked.append(req.full_url)
        if req.full_url == helper_stats.CO2_URL:
            raise OSError("down")
        return Page()

    monkeypatch.setattr(helper_stats.urllib.request, "urlopen", urlopen)
    assert helper_stats.download_co2() == {"ppm": 424.10, "date": "2026-10-18"}
    assert asked == list(helper_stats.CO2_URLS)


def test_bench_step(live, monkeypatch, tmp_path):
    result = tmp_path / "bench-result.json"
    monkeypatch.setattr(helper_stats, "BENCH_RESULT_FILE", str(result))
    scores = {"accuracy": 90.0, "passed": 9, "total": 10, "time": "now"}
    result.write_text(json.dumps({**scores, "details": []}), encoding="utf-8")
    helper_stats.bench_step()
    assert live.get("bench") == scores
    result.unlink()
    helper_stats.bench_step()
    assert live.get("bench") is None


def test_tool_lights_and_links_of_the_last_search(live, monkeypatch, tmp_path):
    monkeypatch.setattr(helper_stats.tool_marks.jarvis_home, "JARVIS_DIR", tmp_path)
    links = tmp_path / "links.txt"
    monkeypatch.setattr(helper_stats.tool_marks, "WEB_LINKS_FILE", links)
    helper_stats.tools_step()
    tools = live.get("tools")
    assert (tools["web"], tools["doc"], tools["web_links"]) == (0.0, 0.0, None)
    (tmp_path / "tool-web_search.txt").write_text("12.5\n")
    links.write_text("13.0\nhttps://example.org/a\n")
    helper_stats.tools_step()
    tools = live.get("tools")
    assert (tools["web"], tools["doc"]) == (12.5, 0.0)
    assert tools["web_links"] == {"at": 13.0, "urls": ["https://example.org/a"]}
