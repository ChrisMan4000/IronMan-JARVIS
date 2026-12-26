"""Live numbers for the HUD (GET / of the helper): hardware, CO2, tool lights and the
benchmark result.

Each value is refreshed by its own background loop, started by start(). A loop that
hits an error keeps running and reports "no value" (None) until the source answers.
"""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.request

import helper_hardware
from helper_live import BenchScore, Co2, ToolLights, live
from helper_runtime import BENCH_RESULT_FILE, every

from openjarvis.tools import tool_marks

logger = logging.getLogger(__name__)

SECONDS_PER_HOUR = 3600
CO2_REFRESH = 6 * SECONDS_PER_HOUR  # a new weekly value is checked 4 times a day
CO2_RETRY = 600  # seconds after a failed download
CO2_URL = "https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_weekly_mlo.txt"
CO2_URL_MIRROR = "https://gml.noaa.gov/aftp/products/trends/co2/co2_weekly_mlo.txt"
CO2_URLS = (CO2_URL, CO2_URL_MIRROR)


# ----------------------------------------------------------------- CO2 value (NOAA)
def co2_of_line(line: str) -> Co2 | None:
    """One line of NOAA's weekly file as {"ppm", "date"}; None without a value."""
    p = line.split()
    if line.startswith("#") or len(p) < 5:
        return None
    try:
        ppm = float(p[4])
        date = "%s-%02d-%02d" % (p[0], int(p[1]), int(p[2]))
    except ValueError:
        return None
    return {"ppm": ppm, "date": date} if ppm > 0 else None  # -999.99: missing week


def latest_co2(text: str) -> Co2 | None:
    """Last valid weekly value of NOAA's Mauna Loa file: {"ppm", "date"}."""
    weeks = [week for line in text.splitlines() if (week := co2_of_line(line))]
    return weeks[-1] if weeks else None


def download_co2() -> Co2 | None:
    """The latest value from NOAA or its mirror, or None when neither has one."""
    for url in CO2_URLS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "jarvis-hud"})
            with urllib.request.urlopen(req, timeout=15) as r:  # nosec B310 - fixed NOAA https URLs
                value = latest_co2(r.read().decode())
        except (OSError, UnicodeDecodeError) as exc:
            logger.debug("co2 download from %s failed: %s", url, exc)
            value = None
        if value:
            return value
    return None


def co2_loop() -> None:
    """Latest weekly CO2 value from NOAA Mauna Loa, refreshed every 6 hours."""
    while True:
        value = download_co2()
        if value:
            live.set("co2", value)
        time.sleep(CO2_REFRESH if value else CO2_RETRY)


# --------------------------------------------------------------- small file readers
def tools_step() -> None:
    """When web_search / oracle_search last ran (for the two HUD lights)."""
    links = tool_marks.last_web_links()
    lights: ToolLights = {
        "now": time.time(),
        "web": tool_marks.last_run("web_search"),
        "doc": tool_marks.last_run("oracle_search"),
        "web_links": {"at": links.saved_at, "urls": links.urls} if links else None,
    }
    live.set("tools", lights)


def bench_step() -> None:
    """The last benchmark result (written by tools\\bench.py)."""
    try:
        with open(BENCH_RESULT_FILE, encoding="utf-8") as f:
            d = json.load(f)
        score: BenchScore = {
            "accuracy": d.get("accuracy"),
            "passed": d.get("passed"),
            "total": d.get("total"),
            "time": d.get("time"),
        }
        live.set("bench", score)
    except (OSError, ValueError):
        live.set("bench", None)


# ---------------------------------------------------------------------------- loops
def start() -> None:
    """Start every sampling loop in the background (world map: helper_geo,
    loaded model: helper_models)."""
    live.set("net", helper_hardware.NO_TRAFFIC)
    loops = [
        every(1, helper_hardware.HardwareSampler().step),
        co2_loop,
        every(1, tools_step),
        every(2, helper_hardware.fans_step),
        every(10, bench_step),
    ]
    for loop in loops:
        threading.Thread(target=loop, daemon=True).start()
