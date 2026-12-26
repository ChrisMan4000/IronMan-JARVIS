"""LM Studio for the HUD: the loaded model, model control (/m/list, /m/set, /m/load)
and the capability check.

Saved per model in ~/.openjarvis: hud-model-settings.json (reasoning, thinking,
context) and hud-model-caps.json (does the model react to the reasoning / thinking
switches). Model ids are checked against LM Studio's own list before any command runs.
"""

from __future__ import annotations

import json
import logging
import subprocess  # nosec B404 - only LM Studio's lms, by its full path (helper_runtime.program)
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypedDict, cast

from helper_http import Handler, need_trusted, query, send
from helper_live import live
from helper_runtime import (
    BYTES_PER_GB,
    NO_WINDOW,
    every,
    program,
    write_json_atomic,
)

from openjarvis.tools import jarvis_home

logger = logging.getLogger(__name__)

SETTINGS_PATH = jarvis_home.path("hud-model-settings.json")
CAPS_PATH = jarvis_home.path("hud-model-caps.json")
CONTEXT_RANGE = (1024, 1048576)
MODELS_URL = "http://localhost:1234/api/v0/models"
CHAT_URL = "http://localhost:1234/v1/chat/completions"
CHANGES = ("set", "load")  # /m/<op> that change something: only from the HUD
PROBE_QUESTION = "What is 17 times 23? Answer with the number only."
PROBE_RETRY_AFTER = 300  # seconds before a failed capability check is tried again

_set_lock = threading.Lock()
_caps_lock = threading.Lock()
_load_lock = threading.Lock()  # one "is it busy? then start" decision at a time


@dataclass
class _ModelWork:
    """What the helper is doing with LM Studio right now (shared by all threads)."""

    loading: str | None = None  # model being loaded, None when idle
    error: str | None = None  # error of the last load
    probing: str | None = None  # model whose switches are being tested
    probe_failed: dict[str, float] = field(default_factory=dict)  # model -> time
    sizes_at: float = 0.0  # when 'lms ls' was last read
    sizes: dict[str, float] = field(default_factory=dict)  # modelKey -> GB


work = _ModelWork()


class ModelSettings(TypedDict):
    """What the HUD can set for one model."""

    reasoning: bool
    thinking: bool
    context: int  # tokens


SET_DEFAULTS: ModelSettings = {"reasoning": False, "thinking": False, "context": 8192}


class ModelChanges(TypedDict, total=False):
    """The settings one /m/set request names."""

    reasoning: bool
    thinking: bool
    context: int


# ----------------------------------------------------------------- saved json files
def _read_for_change(path: Path) -> dict[str, Any]:
    """The saved entries, {} on the first run. Raises OSError or ValueError when the
    file is there but cannot be read: writing it back would lose the other models."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise ValueError("%s is damaged" % path.name) from exc
    if not isinstance(data, dict):
        raise ValueError("%s is damaged" % path.name)
    return data


def _read_json(path: Path) -> dict[str, Any]:
    """The saved entries for showing them; {} when the file cannot be read."""
    try:
        return _read_for_change(path)
    except (OSError, ValueError) as exc:
        logger.debug("%s cannot be read: %s", path, exc)
        return {}


def all_model_settings() -> dict[str, Any]:
    return _read_json(SETTINGS_PATH)


def read_caps() -> dict[str, Any]:
    return _read_json(CAPS_PATH)


def _caps_for_change() -> dict[str, Any]:
    """The saved capability checks. A damaged file starts empty: unlike settings they
    can be measured again. Raises OSError when the file cannot be opened now."""
    try:
        return _read_for_change(CAPS_PATH)
    except ValueError as exc:
        logger.warning("%s, checking the models again", exc)
        return {}


def _with_defaults(saved: dict[str, Any], model: str) -> ModelSettings:
    return cast(ModelSettings, {**SET_DEFAULTS, **saved.get(model, {})})


def model_settings(model: str) -> ModelSettings:
    return _with_defaults(all_model_settings(), model)


def save_model_settings(model: str, changes: ModelChanges) -> ModelSettings:
    """Save changed settings of one model; returns all of its settings."""
    with _set_lock:
        every_model = _read_for_change(SETTINGS_PATH)
        cur: ModelSettings = {**_with_defaults(every_model, model), **changes}
        every_model[model] = cur
        write_json_atomic(SETTINGS_PATH, every_model)
        return cur


def settings_from_query(q: dict[str, str]) -> ModelChanges:
    """The /m/set changes present in the query (context is clamped to CONTEXT_RANGE)."""
    changes: ModelChanges = {}
    if "reasoning" in q:
        changes["reasoning"] = q["reasoning"] == "1"
    if "thinking" in q:
        changes["thinking"] = q["thinking"] == "1"
    if "context" in q:
        lowest, highest = CONTEXT_RANGE
        changes["context"] = max(lowest, min(int(q["context"]), highest))
    return changes


# ------------------------------------------------------------------------ LM Studio
def _lms(*args: str, timeout: float) -> subprocess.CompletedProcess:
    """Run LM Studio's command line tool (full path, argument list, no shell)."""
    return subprocess.run(  # nosec B603 - fixed program, arguments from this file or known model ids
        [program("lms"), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        creationflags=NO_WINDOW,
    )


def _gigabytes(listed: dict[str, Any]) -> float:
    """Size of one model in the lists of the lms tool."""
    return round(listed["sizeBytes"] / BYTES_PER_GB, 1)


def model_sizes() -> dict[str, float]:
    """modelKey -> size in GB from 'lms ls --json' (refreshed every 2 minutes)."""
    if time.time() - work.sizes_at > 120:
        work.sizes_at = time.time()
        try:
            listed = json.loads(_lms("ls", "--json", timeout=15).stdout)
            work.sizes = {
                m["modelKey"]: _gigabytes(m)
                for m in listed
                if m.get("modelKey") and m.get("sizeBytes")
            }
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            logger.debug("lms ls failed, keeping the last known sizes: %s", exc)
    return work.sizes


def list_models() -> list[dict[str, Any]]:
    """All LLMs known to LM Studio with state, context, size and saved settings."""
    with urllib.request.urlopen(MODELS_URL, timeout=5) as r:  # nosec B310 - fixed local URL
        data = json.load(r).get("data", [])
    settings, caps, sizes = all_model_settings(), read_caps(), model_sizes()
    out = []
    for m in data:
        if m.get("type") not in ("llm", "vlm"):
            continue
        row = {
            "id": m["id"],
            "state": m.get("state"),
            "max": m.get("max_context_length"),
            "size_gb": sizes.get(m["id"]),
            "loaded_ctx": m.get("loaded_context_length"),
        }
        row.update(_with_defaults(settings, m["id"]))
        c = caps.get(m["id"])
        row["caps"] = (
            {"reasoning": c["reasoning"], "thinking": c["thinking"]} if c else None
        )
        row["probing"] = work.probing == m["id"]
        out.append(row)
    return out


def _do_load(mid: str, ctx: int) -> None:
    """Unload everything, then load one model with its saved context (in a thread)."""
    try:
        _lms("unload", "--all", timeout=60)
        r = _lms("load", mid, "-c", str(ctx), "-y", timeout=300)
        if r.returncode != 0:
            work.error = ((r.stderr or "") + (r.stdout or ""))[-200:] or "load failed"
    except (OSError, subprocess.SubprocessError) as e:
        work.error = str(e)[:200]
    finally:
        work.loading = None


def start_load(mid: str) -> dict[str, Any]:
    """Start loading a model unless a load is already running."""
    with _load_lock:
        if work.loading:
            return {"error": "busy"}
        ctx = model_settings(mid)["context"]
        # Set before the thread starts, so a second request sees "busy".
        work.loading, work.error = mid, None
    threading.Thread(target=_do_load, args=(mid, ctx), daemon=True).start()
    return {"loading": mid, "context": ctx}


def model_reply(op: str, q: dict[str, str]) -> dict[str, Any]:
    """The answer to /m/<op>. Changes are only accepted for models LM Studio lists."""
    if op == "list":
        return {"models": list_models(), "loading": work.loading, "error": work.error}
    if op not in CHANGES:
        return {"error": "unknown"}
    mid = q.get("model", "")
    if mid not in {m["id"] for m in list_models()}:
        return {"error": "unknown model"}
    if op == "set":
        return dict(save_model_settings(mid, settings_from_query(q)))
    return start_load(mid)


def serve_model_api(h: Handler) -> None:
    """/m/list (read); /m/set and /m/load only from the HUD, only for known models."""
    op = urllib.parse.urlparse(h.path).path[len("/m/") :]
    if op in CHANGES and not need_trusted(h):
        return
    try:
        reply = model_reply(op, query(h))
    except (OSError, ValueError) as exc:  # LM Studio is off, or context is no number
        logger.debug("/m/%s failed: %s", op, exc)
        reply = {"error": str(exc)[:200]}
    except Exception as exc:  # the HUD shows the short text, the log keeps the rest
        logger.exception("/m/%s failed", op)
        reply = {"error": str(exc)[:200]}
    send(h, 200, reply)


# ------------------------------------------------------- the loaded model (GET /)
@dataclass
class _ModelSize:
    """Size of the loaded model, remembered per model (unknown sizes asked again)."""

    model: str | None = None
    gb: float | None = None
    asked_at: float = 0.0


_size = _ModelSize()


def model_size_gb(mid: str | None) -> float | None:
    """Size of the loaded model in GB from 'lms ps --json' (cached per model)."""
    if not mid:
        return None
    recent = time.time() - _size.asked_at < 30  # unknown sizes: ask again after 30 s
    if _size.model == mid and (_size.gb is not None or recent):
        return _size.gb
    _size.model, _size.asked_at, _size.gb = mid, time.time(), None
    try:
        for m in json.loads(_lms("ps", "--json", timeout=10).stdout):
            if m.get("identifier") == mid or m.get("modelKey") == mid:
                _size.gb = _gigabytes(m)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
        logger.debug("lms ps failed, size unknown for now: %s", exc)
        return None
    return _size.gb


def loaded_llm(models: list[dict[str, Any]]) -> str | None:
    loaded = [
        m["id"]
        for m in models
        if m.get("state") == "loaded" and m.get("type") in ("llm", "vlm")
    ]
    return loaded[0] if loaded else None


def model_step() -> None:
    """Which LLM is loaded in LM Studio, and its size."""
    try:
        with urllib.request.urlopen(MODELS_URL, timeout=4) as r:  # nosec B310 - fixed local URL
            model = loaded_llm(json.load(r).get("data", []))
    except (OSError, ValueError):  # LM Studio not running
        model = None
    live.set("model", model)
    live.set("model_gb", model_size_gb(model))


# ----------------------------------------------------------------- capability check
def _probe_call(model: str, extra: dict[str, Any]) -> tuple[int, bool]:
    """One tiny test question to LM Studio: (answer tokens, had reasoning text)."""
    body = {
        "model": model,
        "temperature": 0,
        "max_tokens": 400,
        "messages": [{"role": "user", "content": PROBE_QUESTION}],
        **extra,
    }
    req = urllib.request.Request(
        CHAT_URL,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as r:  # nosec B310 - fixed local URL
        j = json.load(r)
    msg = j["choices"][0]["message"]
    tokens = int((j.get("usage") or {}).get("completion_tokens", 0))
    reasoning = bool(
        (msg.get("reasoning_content") or msg.get("reasoning") or "").strip()
    )
    return tokens, reasoning or "<think>" in (msg.get("content") or "")


def switch_matters(off: tuple[int, bool], on: tuple[int, bool]) -> bool:
    """True when the switch changed whether reasoning shows, or the length by 1.5x."""
    return off[1] != on[1] or max(off[0], on[0]) >= 1.5 * max(1, min(off[0], on[0]))


def probe_model(model: str) -> bool:
    """Test both switches (off and on) and save the result in hud-model-caps.json.

    False when the test did not work out: the model is busy or was unloaded in the
    middle of it, or the file with the other results cannot be read.
    """
    work.probing = model
    try:
        r_off = _probe_call(model, {"reasoning_effort": "none"})
        r_on = _probe_call(model, {"reasoning_effort": "medium"})
        t_off = _probe_call(model, {"chat_template_kwargs": {"enable_thinking": False}})
        t_on = _probe_call(model, {"chat_template_kwargs": {"enable_thinking": True}})
        res = {
            "reasoning": switch_matters(r_off, r_on),
            "thinking": switch_matters(t_off, t_on),
            "detail": {
                "r_off": list(r_off),
                "r_on": list(r_on),
                "t_off": list(t_off),
                "t_on": list(t_on),
            },
        }
        with _caps_lock:
            every_model = _caps_for_change()
            every_model[model] = res
            write_json_atomic(CAPS_PATH, every_model)
        return True
    except (OSError, ValueError, KeyError, IndexError) as exc:
        logger.debug("capability check of %s failed: %s", model, exc)
        return False
    finally:
        work.probing = None


def caps_step() -> None:
    """Test a newly loaded model once (retry a failed test after a few minutes)."""
    m = live.get("model")
    if (
        not m
        or work.probing
        or m in read_caps()
        or time.time() - work.probe_failed.get(m, 0) <= PROBE_RETRY_AFTER
    ):
        return
    if not probe_model(m):
        work.probe_failed[m] = time.time()


def start() -> None:
    """Start both loops in the background."""
    for loop in (every(3, model_step), every(5, caps_step)):
        threading.Thread(target=loop, daemon=True).start()
