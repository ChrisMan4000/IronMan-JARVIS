"""The web_search links file: written by the tool executor, read by the helper."""

from __future__ import annotations

import time

from openjarvis.tools import tool_marks

RESULT = """1. London weather - https://www.metoffice.gov.uk/weather/forecast/gcpvj0v07.
2. BBC (https://www.bbc.com/weather/2643743) and again https://www.metoffice.gov.uk/weather/forecast/gcpvj0v07
3. https://weather.com/a 4. https://example.org/b"""


def test_result_links_first_three_different_addresses():
    assert tool_marks.result_links(RESULT) == [
        "https://www.metoffice.gov.uk/weather/forecast/gcpvj0v07",
        "https://www.bbc.com/weather/2643743",
        "https://weather.com/a",
    ]
    assert tool_marks.result_links("no links here") == []


def test_links_file_round_trip(tmp_path, monkeypatch):
    links = tmp_path / "tool-web_search-links.txt"
    monkeypatch.setattr(tool_marks, "WEB_LINKS_FILE", str(links))
    assert tool_marks.last_web_links() is None  # no search yet
    before = time.time()
    assert tool_marks.save_web_links(RESULT)
    saved = tool_marks.last_web_links()
    assert len(saved.urls) == 4  # all different addresses are kept
    assert before <= saved.saved_at <= time.time()
    links.write_text("not-a-time\nhttps://weather.com/a\n", encoding="utf-8")
    assert tool_marks.last_web_links() is None


def test_reading_drops_what_is_not_a_link(tmp_path, monkeypatch):
    links = tmp_path / "links.txt"
    many = ["https://example.org/%d" % n for n in range(30)]
    links.write_text("\n".join(["1.5", "file:///x", *many]), encoding="utf-8")
    monkeypatch.setattr(tool_marks, "WEB_LINKS_FILE", str(links))
    assert tool_marks.last_web_links() == (1.5, many[: tool_marks.SAVED_LINKS])


def test_result_links_skip_pictures_and_redirects():
    text = (
        "https://www.accuweather.com/en/jp/tokyo/226396/weather-forecast/226396 "
        "https://www.accuweather.com/images/weathericons/v2a/34.svg "
        "https://www.accuweather.com/web-api/three-day-redirect?key=226396&target= "
        "https://example.org/logo.PNG?x=1 https://weather.com/tokyo"
    )
    assert tool_marks.result_links(text) == [
        "https://www.accuweather.com/en/jp/tokyo/226396/weather-forecast/226396",
        "https://weather.com/tokyo",
    ]
