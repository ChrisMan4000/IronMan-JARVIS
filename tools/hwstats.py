"""The Jarvis helper (port 8765, this PC only): the local backend of the HUD.

Serves live stats (GET /), document links and word counts, model control, the smart
home settings and HUD shortcuts for Hue, Tado, news and web search. Start it with:
  uv run --no-sync python tools\\hwstats.py
The file is still named after its first job because the start scripts call it by name.

The parts live next to this file:
  helper_http       who may ask (security rules), how answers are sent
  helper_live       the live values of GET /, shared by the parts
  helper_runtime    shared by the parts: background loops, programs, files
  helper_stats      the live values: CO2, tool lights, benchmark, and the loops
  helper_hardware   CPU, RAM, network, GPU, fans
  helper_geo        world map of the open internet connections
  helper_models     the loaded model, model control (/m/...)
  helper_docs       documents (/doc, /docexists, /count)
  helper_smarthome  smart home cards of the settings (/smarthome)
  helper_other_devices  the list of other devices in the same settings
  helper_windows    saving a Windows setting, opening a setup window
  helper_tado       Tado login from the settings (/tadosetup)

An optional hwstats_private.py (not in the repo) can add more:
  routes() -> {path: route}         extra or replaced routes, read once at start
  helper_smarthome.EXTRA[id] = ...  extra smart home cards, filled in by routes()
"""

from __future__ import annotations

import logging
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import helper_docs
import helper_geo
import helper_models
import helper_stats
from helper_http import PORT, Outcome, Route, host_ok, send, trusted_tool_route
from helper_live import live
from helper_smarthome import serve_smarthome
from helper_tado import serve_tado_setup

from openjarvis.tools.hue_set import HueSetTool
from openjarvis.tools.oracle_search import OracleSearchTool
from openjarvis.tools.rss_news import FEEDS, RssNewsTool
from openjarvis.tools.tado_heating import TadoHeatingTool
from openjarvis.tools.web_search import WebSearchTool

logger = logging.getLogger(__name__)

try:  # optional private routes next to this file (never in the public repo)
    import hwstats_private
except ImportError as exc:
    hwstats_private = None
    if exc.name != "hwstats_private":  # it is there, but something it needs is not
        logger.warning("hwstats_private.py not loaded: %s", exc)

QUERY_CHARS = {"room": 60, "state": 5, "search": 200}
SEARCH_REPLY_CHARS = 6000


# --------------------------------------------------------- HUD shortcuts (HUD only)
def switch_hue(q: dict[str, str]) -> Outcome:
    """/hue?room=<text>&state=on|off -> switch a Hue room (same code as hue_set)."""
    return HueSetTool().execute(
        room=q.get("room", "")[: QUERY_CHARS["room"]],
        state=q.get("state", "")[: QUERY_CHARS["state"]],
    )


def switch_tado(q: dict[str, str]) -> Outcome:
    """/tado?action=resume|off&room=<name> -> Tado heating (other actions refused)."""
    if q.get("action", "") not in ("resume", "off"):
        return {"ok": False, "text": "refused: only resume and off are allowed here"}
    return TadoHeatingTool().execute(
        action=q["action"], room=q.get("room", "")[: QUERY_CHARS["room"]]
    )


def read_news(q: dict[str, str]) -> Outcome:
    """/news?feed=<short name>&limit=<1-10> -> headlines (built-in feed names only)."""
    feed = q.get("feed", "")
    if feed not in FEEDS:
        return {"ok": False, "text": "unknown feed name"}
    return RssNewsTool().execute(feed=feed, limit=q.get("limit"))


def search_web(q: dict[str, str]) -> Outcome:
    """/search?q=<text> -> web_search result (fallback when the model skipped it)."""
    text = q.get("q", "").strip()[: QUERY_CHARS["search"]]
    if not text:
        return {"ok": False, "text": "empty query"}
    return WebSearchTool().execute(query=text, max_results=5)


def search_documents(q: dict[str, str]) -> Outcome:
    """/docsearch?q=<text> -> oracle_search passages (when the model skipped it)."""
    text = q.get("q", "").strip()[: QUERY_CHARS["search"]]
    if not text:
        return {"ok": False, "text": "empty query"}
    return OracleSearchTool().execute(query=text, limit=4)


# --------------------------------------------------------------------------- routes
ROUTES: dict[str, Route] = {
    "/": lambda h: send(h, 200, live.snapshot()),
    "/hue": trusted_tool_route("hue", switch_hue),
    "/tado": trusted_tool_route("tado", switch_tado),
    "/tadosetup": serve_tado_setup,
    "/smarthome": serve_smarthome,
    "/news": trusted_tool_route("news", read_news),
    "/search": trusted_tool_route("search", search_web, SEARCH_REPLY_CHARS),
    "/docsearch": trusted_tool_route("docsearch", search_documents, SEARCH_REPLY_CHARS),
    "/count": helper_docs.serve_count,
    "/docexists": helper_docs.serve_docexists,
    "/doc": helper_docs.serve_doc,
}


def private_routes() -> dict[str, Route]:
    """Extra routes from an optional hwstats_private.py next to this file."""
    if hwstats_private is None:
        return {}
    return hwstats_private.routes()


class HelperHandler(BaseHTTPRequestHandler):
    """Routes GET requests. Anything with a wrong Host header is refused first."""

    routes: dict[str, Route] = ROUTES

    def do_GET(self) -> None:
        if not host_ok(self):
            return send(self, 403, {"error": "bad host"})
        path = urllib.parse.urlparse(self.path).path
        is_model_api = path.startswith("/m/")
        route = helper_models.serve_model_api if is_model_api else self.routes.get(path)
        if route is None:
            return send(self, 404, {"error": "not found"})
        try:
            route(self)
        except ConnectionError:  # the browser went away before it had the answer
            logger.debug("%s: the browser is gone", path)
        except Exception as exc:
            logger.exception("%s failed", path)
            send(self, 500, {"error": type(exc).__name__})

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - base name
        """Requests go to the debug log instead of the console."""
        logger.debug("%s " + format, self.address_string(), *args)


def main() -> None:
    logging.basicConfig(
        level=logging.WARNING, format="%(asctime)s %(name)s: %(message)s"
    )
    # A private route may replace a public one.
    HelperHandler.routes = {**ROUTES, **private_routes()}
    helper_stats.start()
    helper_geo.start()
    helper_models.start()
    print("Jarvis helper on http://127.0.0.1:%d" % PORT)
    ThreadingHTTPServer(("127.0.0.1", PORT), HelperHandler).serve_forever()


if __name__ == "__main__":
    main()
