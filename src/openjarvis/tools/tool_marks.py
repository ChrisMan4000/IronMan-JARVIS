"""Small files the HUD reads through the helper: when a search tool last ran, and
the web addresses the last web_search returned (IronMan J.A.R.V.I.S.).

The HUD shows these as the WEB / DOC lights and adds a "Links:" line when a small
model forgot to write one.
"""

from __future__ import annotations

import logging
import re
import time
from typing import NamedTuple

from openjarvis.tools import jarvis_home

logger = logging.getLogger(__name__)

WEB_LINKS_FILE = jarvis_home.path("tool-web_search-links.txt")
MAX_LINKS = 3  # links the HUD adds when the model wrote none
SAVED_LINKS = 20  # links kept, so the HUD can check the model's links
_URL = re.compile(r"https?://[^\s\"'<>()\[\]{}|\\^`]+")
# pictures, styles, scripts and redirect helpers in page text are no use as links
_NOT_A_PAGE = re.compile(
    r"\.(svg|png|jpe?g|gif|webp|ico|css|js|woff2?)(\?|#|$)|/redirect|[?&]redirect=|/web-api/",
    re.IGNORECASE,
)


def last_run(tool_name: str) -> float:
    """When the tool last ran (seconds since 1970), 0 when it never did."""
    try:
        text = jarvis_home.path("tool-%s.txt" % tool_name).read_text(encoding="utf-8")
        return float(text)
    except (OSError, ValueError):
        return 0.0


class SavedLinks(NamedTuple):
    """The links of the last web search."""

    saved_at: float  # seconds since 1970
    urls: list[str]


def result_links(text: str, limit: int = MAX_LINKS) -> list[str]:
    """The first different web addresses in a tool result, in order."""
    links: list[str] = []
    for url in _URL.findall(text or ""):
        url = url.rstrip(".,;:!?")
        if _NOT_A_PAGE.search(url):
            continue
        if url not in links:
            links.append(url)
        if len(links) == limit:
            break
    return links


def save_web_links(text: str) -> bool:
    """Write "<time>" and the result's links (one per line) for the helper; False if
    the file could not be written (the answer itself is not affected)."""
    lines = [str(time.time()), *result_links(text, SAVED_LINKS)]
    try:
        jarvis_home.write_text_atomic(WEB_LINKS_FILE, "\n".join(lines) + "\n")
    except OSError as exc:
        logger.debug("web links not saved: %s", exc)
        return False
    return True


def last_web_links() -> SavedLinks | None:
    """What save_web_links() wrote last; None without a search or a readable file."""
    try:
        with open(WEB_LINKS_FILE, encoding="utf-8") as f:
            words = f.read().split()
        saved_at = float(words[0])
    except (OSError, ValueError, IndexError):
        return None
    links = [w for w in words[1:] if w.startswith(("http://", "https://"))]
    return SavedLinks(saved_at, links[:SAVED_LINKS])
