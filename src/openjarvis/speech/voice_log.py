"""voice.log: warnings and errors of the voice code, in ~/.openjarvis/logs.

The server window scrolls away; this file still names the real error, for example
graphics memory. No speech text is logged.
"""

from __future__ import annotations

import logging
import os
from logging.handlers import RotatingFileHandler

from openjarvis.tools import jarvis_home

logger = logging.getLogger(__name__)

VOICE_LOG = jarvis_home.path("logs", "voice.log")
# the server's speech routes log there too: they catch what the voice raises
LOGGED_MODULES = (
    "openjarvis.speech.chatterbox_tts",
    "openjarvis.speech.chatterbox_model",
    "openjarvis.speech.chatterbox_stream",
    "openjarvis.server.api_routes",
)


def start() -> None:
    """Begin writing the file; calling it again changes nothing."""
    log_file = os.path.abspath(VOICE_LOG)
    first = logging.getLogger(LOGGED_MODULES[0])
    if any(getattr(h, "baseFilename", "") == log_file for h in first.handlers):
        return
    try:
        VOICE_LOG.parent.mkdir(parents=True, exist_ok=True)
        handler = RotatingFileHandler(
            VOICE_LOG, maxBytes=500_000, backupCount=1, encoding="utf-8"
        )
    except OSError:  # the voice works without its log file
        logger.warning("cannot write %s", VOICE_LOG, exc_info=True)
        return
    handler.setLevel(logging.WARNING)
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    )
    for name in LOGGED_MODULES:
        logging.getLogger(name).addHandler(handler)
