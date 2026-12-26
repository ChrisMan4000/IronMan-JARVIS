"""Shared by all parts of the helper: background loops, programs, files.

Used by the other helper_* modules and bench.
"""

from __future__ import annotations

import functools
import json
import logging
import os
import shutil
import time
from collections.abc import Callable
from typing import Any

from openjarvis.tools import jarvis_home

logger = logging.getLogger(__name__)

JARVIS_DIR = jarvis_home.JARVIS_DIR
BENCH_RESULT_FILE = jarvis_home.path("bench-result.json")  # bench.py -> HUD
BYTES_PER_GB = 1e9
NO_WINDOW = 0x08000000  # CREATE_NO_WINDOW: no console flashes when calling lms


@functools.lru_cache(maxsize=None)
def program(name: str) -> str:
    """Full path of a command-line program (found once on PATH), else its plain name.

    A full path means a file of the same name in the current folder is never started.
    """
    return shutil.which(name) or name


def write_json_atomic(path: str | os.PathLike[str], data: Any, indent: int = 2) -> None:
    jarvis_home.write_text_atomic(path, json.dumps(data, indent=indent))


def every(seconds: float, step: Callable[[], None]) -> Callable[[], None]:
    """Loop: run step, then wait; an unexpected error is logged once, never fatal."""

    def loop() -> None:
        reported = False
        while True:
            try:
                step()
                reported = False
            except Exception:  # keep the HUD value loop alive whatever one source does
                if not reported:
                    logger.exception(
                        "%s failed (logged once until it works again)",
                        step.__qualname__,
                    )
                    reported = True
            time.sleep(seconds)

    return loop
