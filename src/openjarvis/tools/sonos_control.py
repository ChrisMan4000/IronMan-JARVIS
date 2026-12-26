"""Sonos tool: control one Sonos soundbar/speaker (made for the Arc Ultra) locally.

No account and no cloud: Sonos speakers accept UPnP/SOAP commands on port 1400 of the
home network. The speaker address comes from the user env var SONOS_IP (empty: the
tool does nothing). Only private addresses are accepted.
Actions: status, play, pause, next, previous, volume (0-100), volume_up, volume_down,
mute, unmute, favorites (list the Sonos favorites), play_favorite (start one by name)
and tv (switch to TV sound). Every change is read back and reported as
"Verified: YES/NO". read_state(), now_playing() and list_favorites() are also used by
the local home-world helper.
"""

from __future__ import annotations

import difflib
import html
import json
import logging
import re
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, TypedDict

from openjarvis.core.registry import ToolRegistry
from openjarvis.core.types import ToolResult
from openjarvis.tools import device_log, jarvis_home, tool_reply
from openjarvis.tools._stubs import BaseTool, ToolSpec
from openjarvis.tools.tool_reply import InputError
from openjarvis.tools.user_env import is_private_ip, user_env

logger = logging.getLogger(__name__)

TOOL_NAME = "sonos_control"
_reply = tool_reply.reply_for(TOOL_NAME)
VOLUME_CAP = 80  # a voice command never sets the volume above this
VOLUME_STEP = 10  # volume_up / volume_down change by this much
TIMEOUT = 4  # seconds for one request to the speaker
SPEAKER_READ_BACK_DELAY = 0.6  # seconds before the speaker is read back
LOG_FILE = jarvis_home.path("sonos-set-log.txt")
PLAYING = ("PLAYING", "TRANSITIONING")
PLAY_ARGS = "<Speed>1</Speed>"
STOPPED = ("PAUSED_PLAYBACK", "STOPPED")
LONG_TIMEOUT = 15  # starting a stream can take the speaker several seconds
PLAY_FAV_DELAY = 1.5  # seconds before a started favorite is read back (radio is slow)
# favorites with these addresses are played through the speaker queue
QUEUE_SCHEMES = ("x-rincon-cpcontainer", "x-rincon-playlist", "file:")

_AVT = (
    "/MediaRenderer/AVTransport/Control",
    "urn:schemas-upnp-org:service:AVTransport:1",
)
_RC = (
    "/MediaRenderer/RenderingControl/Control",
    "urn:schemas-upnp-org:service:RenderingControl:1",
)
_CD = (
    "/MediaServer/ContentDirectory/Control",
    "urn:schemas-upnp-org:service:ContentDirectory:1",
)
UNREACHABLE = "Cannot reach the speaker (off, asleep or wrong IP?)."
_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class SonosError(Exception):
    """The speaker cannot be used, or refused; the message goes to the user. A request
    that makes no sense raises InputError instead."""


class SonosState(TypedDict):
    state: str  # UPnP transport state, e.g. PLAYING
    volume: int  # 0-100
    muted: bool
    source: str  # "TV" or "stream/other"


class Favorite(TypedDict):
    title: str
    service: str
    art: str  # http(s) address of the picture, or ""
    uri: str
    meta: str
    playable: bool  # False for folders


def _xml(text: str) -> str:
    """Text made safe for an XML element."""
    return html.escape(text, quote=False)


def speaker_ip() -> str:
    """The speaker address from SONOS_IP; must be a private network address."""
    ip = user_env("SONOS_IP")
    if not ip:
        raise SonosError("SONOS_IP is not set (user environment variable).")
    if not is_private_ip(ip):
        raise SonosError("SONOS_IP must be a private network address.")
    return ip


def _unreachable(cause: OSError) -> SonosError:
    """The error for the user; the log keeps whether it was a timeout, a refusal ..."""
    logger.debug("speaker not reached: %s: %s", type(cause).__name__, cause)
    return SonosError(UNREACHABLE)


def _log_change(action: str, value: int | None = None, name: str | None = None) -> None:
    """One line in sonos-set-log.txt for a change the speaker was sent."""
    change = {"action": action, "value": value, "name": name}
    device_log.append_change(LOG_FILE, json.dumps(change))


def _soap(
    service: tuple[str, str],
    action: str,
    args: str = "",
    instance: bool = True,
    timeout: float | None = None,
) -> str:
    """Send one UPnP action; return the reply text. Raises SonosError."""
    path, urn = service
    body = (
        '<?xml version="1.0"?><s:Envelope'
        ' xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'
        ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
        '<u:%s xmlns:u="%s">%s%s</u:%s></s:Body></s:Envelope>'
    ) % (action, urn, "<InstanceID>0</InstanceID>" if instance else "", args, action)
    req = urllib.request.Request(
        "http://%s:1400%s" % (speaker_ip(), path),
        data=body.encode("utf-8"),
        headers={
            "Content-Type": 'text/xml; charset="utf-8"',
            "SOAPACTION": '"%s#%s"' % (urn, action),
        },
    )
    try:
        with _NO_PROXY.open(req, timeout=timeout or TIMEOUT) as resp:
            return resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        code = re.search(r"<errorCode>(\d+)</errorCode>", text)
        raise SonosError(
            "The speaker refused %s (UPnP error %s). It may not allow this with"
            " the current source (for example next/previous on TV sound)."
            % (action, code.group(1) if code else e.code)
        ) from e
    except OSError as e:
        raise _unreachable(e) from e


def _tag(text: str, name: str) -> str:
    m = re.search(r"<%s>([^<]*)</%s>" % (name, name), text)
    return m.group(1) if m else ""


def read_state() -> SonosState:
    """Transport state, volume (0-100), mute and a rough source of the speaker."""
    transport = _soap(_AVT, "GetTransportInfo")
    volume = _soap(_RC, "GetVolume", "<Channel>Master</Channel>")
    mute = _soap(_RC, "GetMute", "<Channel>Master</Channel>")
    media = _soap(_AVT, "GetMediaInfo")
    uri = _tag(media, "CurrentURI")
    return {
        "state": _tag(transport, "CurrentTransportState") or "UNKNOWN",
        "volume": int(_tag(volume, "CurrentVolume") or 0),
        "muted": _tag(mute, "CurrentMute") == "1",
        "source": "TV" if uri.startswith("x-sonos-htastream") else "stream/other",
    }


def _describe(st: SonosState) -> str:
    return "%s, volume %d%%%s, source %s" % (
        st["state"],
        st["volume"],
        " (muted)" if st["muted"] else "",
        st["source"],
    )


def _set_volume(level: int) -> None:
    _soap(
        _RC,
        "SetVolume",
        "<Channel>Master</Channel><DesiredVolume>%d</DesiredVolume>" % level,
    )


def _udn() -> str:
    """The speaker's RINCON id (needed for the queue and TV input addresses)."""
    try:
        with _NO_PROXY.open(
            "http://%s:1400/xml/device_description.xml" % speaker_ip(), timeout=TIMEOUT
        ) as resp:
            text = resp.read().decode("utf-8", "replace")
    except OSError as e:
        raise _unreachable(e) from e
    m = re.search(r"<UDN>uuid:(RINCON_[0-9A-Fa-f]+)</UDN>", text)
    if not m:
        raise SonosError("The speaker did not report its id.")
    return m.group(1)


def list_favorites() -> list[Favorite]:
    """The Sonos favorites: title, service, art (http only), playable, uri, meta."""
    reply = _soap(
        _CD,
        "Browse",
        "<ObjectID>FV:2</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag>"
        "<Filter>*</Filter><StartingIndex>0</StartingIndex>"
        "<RequestedCount>100</RequestedCount>"
        "<SortCriteria></SortCriteria>",
        instance=False,
    )
    found = re.search(r"<Result>(.*?)</Result>", reply, re.S)
    didl = html.unescape(found.group(1)) if found else ""
    out: list[Favorite] = []
    for item in re.findall(r"<item\b.*?</item>", didl, re.S):
        res = re.search(r"<res[^>]*>(.*?)</res>", item, re.S)
        uri = html.unescape(res.group(1)).strip() if res else ""
        art = html.unescape(_tag(item, "upnp:albumArtURI")).strip()
        out.append(
            {
                "title": html.unescape(_tag(item, "dc:title")).strip(),
                "service": html.unescape(_tag(item, "r:description")).strip(),
                "art": art if art.startswith(("http://", "https://")) else "",
                "uri": uri,
                "meta": html.unescape(_tag(item, "r:resMD")),
                "playable": bool(uri),
            }
        )
    return [f for f in out if f["title"]]


def _find_favorite(name: str, favs: list[Favorite]) -> Favorite:
    want = name.strip().lower()
    if not want:
        raise InputError(
            "play_favorite needs the name of a favorite (see action favorites)."
        )
    exact = [f for f in favs if f["title"].lower() == want]
    if len(exact) == 1:
        return exact[0]
    part = [f for f in favs if want in f["title"].lower()]
    if len(part) == 1:
        return part[0]
    if len(part) > 1:
        raise InputError(
            "More than one favorite matches '%s': %s."
            % (name, ", ".join(f["title"] for f in part))
        )
    by_service = [f for f in favs if f["service"].lower() == want and f["playable"]]
    if len(by_service) == 1:
        return by_service[0]
    titles = [f["title"].lower() for f in favs]
    close = difflib.get_close_matches(want, titles, n=1, cutoff=0.6)
    if close:
        return favs[titles.index(close[0])]
    raise InputError(
        "No favorite named '%s'. Favorites: %s."
        % (name, ", ".join(f["title"] for f in favs) or "none")
    )


def play_favorite(name: str) -> Favorite:
    """Start one favorite by (fuzzy) name; return it.

    Raises InputError for an unknown name, SonosError when it cannot be played.
    """
    fav = _find_favorite(name, list_favorites())
    if not fav["playable"]:
        raise SonosError("'%s' is a folder; open it in the Sonos app." % fav["title"])
    uri, meta = fav["uri"], fav["meta"]
    if uri.startswith(QUEUE_SCHEMES):  # playlists/albums: fill the queue
        _soap(_AVT, "RemoveAllTracksFromQueue")
        _soap(
            _AVT,
            "AddURIToQueue",
            "<EnqueuedURI>%s</EnqueuedURI><EnqueuedURIMetaData>%s</EnqueuedURIMetaData>"
            "<DesiredFirstTrackNumberEnqueued>0</DesiredFirstTrackNumberEnqueued>"
            "<EnqueueAsNext>1</EnqueueAsNext>" % (_xml(uri), _xml(meta)),
            timeout=LONG_TIMEOUT,
        )
        _soap(
            _AVT,
            "SetAVTransportURI",
            "<CurrentURI>x-rincon-queue:%s#0</CurrentURI>"
            "<CurrentURIMetaData></CurrentURIMetaData>" % _udn(),
            timeout=LONG_TIMEOUT,
        )
    else:  # radio streams and the like
        _soap(
            _AVT,
            "SetAVTransportURI",
            "<CurrentURI>%s</CurrentURI><CurrentURIMetaData>%s</CurrentURIMetaData>"
            % (_xml(uri), _xml(meta)),
            timeout=LONG_TIMEOUT,
        )
    _soap(_AVT, "Play", PLAY_ARGS, timeout=LONG_TIMEOUT)
    return fav


def _junk_title(title: str) -> bool:
    return bool(
        not title
        or len(title) > 80
        or re.search(r"\?\w+=", title)  # a stream address with its options
        or title.startswith("x-")
        or title == "NOT_IMPLEMENTED"
    )


def now_playing() -> str:
    """Title and artist of the current track, or empty (TV sound has none)."""
    try:
        info = _soap(_AVT, "GetPositionInfo")
    except SonosError:
        return ""
    meta = html.unescape(_tag(info, "TrackMetaData"))
    title = html.unescape(_tag(meta, "dc:title")).strip()
    artist = html.unescape(_tag(meta, "dc:creator")).strip()
    if _junk_title(title):  # radio ads and streams: use the station name instead
        try:
            media = _soap(_AVT, "GetMediaInfo")
        except SonosError:
            return ""
        station_meta = html.unescape(_tag(media, "CurrentURIMetaData"))
        station = html.unescape(_tag(station_meta, "dc:title")).strip()
        return "" if _junk_title(station) else station
    return "%s - %s" % (title, artist) if artist else title


def _favorites_text() -> str:
    favs = list_favorites()
    if not favs:
        return (
            "No Sonos favorites found."
            " Add some in the Sonos app (My Sonos > Favorites)."
        )
    ok = [
        "%s (%s)" % (f["title"], f["service"]) if f["service"] else f["title"]
        for f in favs
        if f["playable"]
    ]
    app = [f["title"] for f in favs if not f["playable"]]
    text = "Favorites you can start: %s." % ("; ".join(ok) or "none")
    if app:
        text += " Only in the Sonos app: %s." % ", ".join(app)
    return text


def _play_favorite_text(name: Any) -> tuple[str, bool]:
    fav = play_favorite(str(name or ""))
    _log_change("play_favorite", name=fav["title"])
    time.sleep(PLAY_FAV_DELAY)
    now = read_state()
    ok = now["state"] in PLAYING
    where = " (%s)" % fav["service"] if fav["service"] else ""
    text = "Started favorite '%s'%s. Now: %s. Verified: %s." % (
        fav["title"],
        where,
        _describe(now),
        "YES" if ok else "NO",
    )
    return text, ok


def _tv_text() -> tuple[str, bool]:
    _soap(
        _AVT,
        "SetAVTransportURI",
        "<CurrentURI>x-sonos-htastream:%s:spdif</CurrentURI>"
        "<CurrentURIMetaData></CurrentURIMetaData>" % _udn(),
    )
    _log_change("tv")
    time.sleep(SPEAKER_READ_BACK_DELAY)
    now = read_state()
    ok = now["source"] == "TV"
    text = (
        "Switched to TV sound. Now: %s. Verified: %s."
        " (You hear something only while the TV sends sound.)"
        % (_describe(now), "YES" if ok else "NO")
    )
    return text, ok


def _status_text() -> tuple[str, bool]:
    now = read_state()
    playing = now_playing() if now["state"] in PLAYING else ""
    extra = ". Playing: %s" % playing if playing else ""
    return "Sonos: " + _describe(now) + extra, True


def _sent_text(what: str, confirmed: Callable[[SonosState], bool]) -> tuple[str, bool]:
    """Wait, read the speaker back and say whether it shows the change."""
    time.sleep(SPEAKER_READ_BACK_DELAY)
    now = read_state()
    ok = confirmed(now)
    text = "Sent %s. Now: %s. Verified: %s." % (
        what,
        _describe(now),
        "YES" if ok else "NO",
    )
    return text, ok


@dataclass(frozen=True)
class _Command:
    """One fixed command and the speaker state that confirms it."""

    service: tuple[str, str]
    name: str
    args: str
    confirmed: Callable[[SonosState], bool]


_MUTE_ARGS = "<Channel>Master</Channel><DesiredMute>%d</DesiredMute>"
_COMMANDS = {
    "play": _Command(_AVT, "Play", PLAY_ARGS, lambda s: s["state"] in PLAYING),
    "pause": _Command(_AVT, "Pause", "", lambda s: s["state"] in STOPPED),
    "mute": _Command(_RC, "SetMute", _MUTE_ARGS % 1, lambda s: s["muted"]),
    "unmute": _Command(_RC, "SetMute", _MUTE_ARGS % 0, lambda s: not s["muted"]),
}


def _command_text(action: str) -> tuple[str, bool]:
    command = _COMMANDS[action]
    _soap(command.service, command.name, command.args)
    _log_change(action)
    return _sent_text(action, command.confirmed)


def _skip_text(action: str) -> tuple[str, bool]:
    _soap(_AVT, "Next" if action == "next" else "Previous")
    _log_change(action)
    time.sleep(SPEAKER_READ_BACK_DELAY)
    text = "Sent %s. Now: %s. (No read-back possible for track skips.)" % (
        action,
        _describe(read_state()),
    )
    return text, True


def _volume_level(value: Any) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError, OverflowError):  # OverflowError: infinity
        raise InputError("volume needs a number 0-100.") from None


def _change_volume(action: str, target: int) -> tuple[str, bool]:
    """Set the volume within 0 to VOLUME_CAP and read it back."""
    level = max(0, min(VOLUME_CAP, target))
    note = " (limited to the cap of %d%%)" % VOLUME_CAP if target > VOLUME_CAP else ""
    _set_volume(level)
    _log_change(action, value=level)
    return _sent_text(action + note, lambda s: s["volume"] == level)


def _step_volume(action: str, step: int) -> tuple[str, bool]:
    return _change_volume(action, read_state()["volume"] + step)


# action -> what to do with its value; each returns (text, ok)
_HANDLERS: dict[str, Callable[[Any], tuple[str, bool]]] = {
    "status": lambda _v: _status_text(),
    "play": lambda _v: _command_text("play"),
    "pause": lambda _v: _command_text("pause"),
    "next": lambda _v: _skip_text("next"),
    "previous": lambda _v: _skip_text("previous"),
    "volume": lambda v: _change_volume("volume", _volume_level(v)),
    "volume_up": lambda _v: _step_volume("volume_up", VOLUME_STEP),
    "volume_down": lambda _v: _step_volume("volume_down", -VOLUME_STEP),
    "mute": lambda _v: _command_text("mute"),
    "unmute": lambda _v: _command_text("unmute"),
    "favorites": lambda _v: (_favorites_text(), True),
    "play_favorite": _play_favorite_text,
    "tv": lambda _v: _tv_text(),
}
ACTIONS = tuple(_HANDLERS)


def run_action(action: str, value: Any = None) -> tuple[str, bool]:
    """Do one action, read the speaker back, return (text, ok).

    Raises InputError for a bad request, SonosError for trouble with the speaker.
    """
    handler = _HANDLERS.get(str(action or "status").strip().lower())
    if handler is None:
        raise InputError("Unknown action. Use: %s." % ", ".join(ACTIONS))
    return handler(value)


@ToolRegistry.register(TOOL_NAME)
class SonosControlTool(BaseTool):
    tool_id = TOOL_NAME

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(
            name=TOOL_NAME,
            description=(
                "Sonos sound bar / Arc / TV speaker. Actions: status, play, pause,"
                " next, previous, volume (value 0-100), volume_up, volume_down,"
                " mute, unmute, favorites (list names), play_favorite (name, e.g."
                " FluxFM), tv (TV sound)."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": list(ACTIONS),
                        "description": "one of: " + ", ".join(ACTIONS),
                    },
                    "value": {
                        "type": "integer",
                        "description": "volume 0-100 (only for action volume)",
                    },
                    "name": {
                        "type": "string",
                        "description": "favorite name (only for action play_favorite)",
                    },
                },
                "required": ["action"],
            },
            category="smart-home",
        )

    @tool_reply.errors_as_replies(
        TOOL_NAME, "Sonos error", {SonosError: "{label}: {error}"}
    )
    def execute(self, **params: Any) -> ToolResult:
        action = str(params.get("action") or "status")
        value = params.get("value")
        if action.strip().lower() == "play_favorite":
            value = params.get("name") or value
        text, ok = run_action(action, value)
        return _reply(text, ok)
