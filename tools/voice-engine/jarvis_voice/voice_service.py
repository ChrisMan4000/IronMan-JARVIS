"""State and actions of the HUD voice service. The routes are in hud_server.py."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any, Literal

from fastapi import WebSocket, WebSocketDisconnect

from . import voice_library
from .audio import Mic, Player
from .config import Config, HudVoice
from .engine import Ears
from .hud_engine import HudEngine, parse_numbers, voice_message
from .interfaces import Message
from .loading import load_aec, load_tts
from .logs import log
from .mood import Mood
from .stt import Whisper
from .vad import Silero

Send = Callable[[Message], None]
Voices = dict[str, HudVoice]
EngineLoader = Callable[[Config, Send, Mood], Awaitable[tuple[HudEngine, Voices]]]
ServiceState = Literal["loading", "ready", "error"]
MAX_MOOD_STYLE = 200


async def load_hud_engine(
    cfg: Config, send: Send, mood: Mood
) -> tuple[HudEngine, Voices]:
    """The PC's engine with its models, microphone and speaker, and the voices it
    speaks: engine.tts.voices is the same dictionary."""
    aec = load_aec(cfg, log)
    voices = voice_library.all_voices(cfg)
    tts, pool = await load_tts(cfg, voices)
    stt, vad = Whisper(cfg["stt"]), Silero()
    player = Player(cfg["audio"]["output_device"], aec=aec)
    mic = Mic(cfg["audio"]["input_device"], aec=aec)
    engine = HudEngine(cfg, player, tts, Ears(mic, vad, stt), send, pool, mood)
    engine.send_spectrum = True
    return engine, voices


def next_voice(current: str, asked: str | None, style_changed: bool) -> str | None:
    """Voice to load, or None. current = the one asked for last: it may still be
    loading while the next setting arrives."""
    wanted = asked or current
    return wanted if wanted != current or style_changed else None


class VoiceService:
    def __init__(self, cfg: Config, load: EngineLoader = load_hud_engine) -> None:
        self.cfg = cfg
        self.load = load
        self.engine: HudEngine | None = None
        self.voices: Voices = {}  # what the engine can speak, with labels for the HUD
        self.state: ServiceState = "loading"
        self.start_error = ""  # why the engine did not start
        self.problem = ""  # what a page that connects later must know
        self.settings: Message = {}
        self.requested_voice: str | None = None  # asked for last, may still be loading
        self.mood = Mood()
        self.clients: set[WebSocket] = set()
        self.phones: set[Send] = set()  # one send function per connected phone
        self.loop: asyncio.AbstractEventLoop | None = None
        self._tasks: set[asyncio.Task[None]] = set()

    @property
    def status(self) -> str:
        """The state as the HUD reads it: loading, ready or "error: <reason>"."""
        return (
            f"error: {self.start_error}"[:200] if self.state == "error" else self.state
        )

    # ---------- start ----------
    def start(self) -> None:
        self.loop = asyncio.get_running_loop()
        self.run_task(self.boot(), "voice engine")

    def run_task(self, work: Coroutine[Any, Any, None], what: str) -> None:
        """Work in the background; its error goes to the log and the pages."""
        task = asyncio.create_task(self._watched(work, what))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _watched(self, work: Coroutine[Any, Any, None], what: str) -> None:
        try:
            await work
        except Exception as ex:
            log(f"{what} error:", repr(ex))
            self.notify(voice_message(self.voice(), False, f"{what}: {ex}"[:200]))

    async def boot(self) -> None:
        try:
            engine, voices = await self.load(self.cfg, self.send, self.mood)
        except Exception as ex:
            log("voice engine did not start:", repr(ex))
            self.state, self.start_error = "error", str(ex)
            self._tell_problem(f"engine did not start: {ex}")
            return
        self.engine, self.voices, self.state = engine, voices, "ready"
        self.send(self.hello())
        log("HUD voice engine READY on ws://127.0.0.1:8767/ws")
        try:
            if isinstance(engine.ears.mic, Mic):
                engine.ears.mic.start(asyncio.get_running_loop())
            await engine.run()
        except Exception as ex:  # he can still speak, and phones have their own ears
            log("microphone stopped:", repr(ex))
            self._tell_problem(f"microphone stopped: {ex}")

    def _tell_problem(self, text: str) -> None:
        self.problem = text[:200]
        self.send(self.hello())
        self.send(voice_message(self.voice(), False, self.problem))

    # ---------- messages ----------
    def send(self, msg: Message) -> None:
        """To the PC page."""
        if self.loop is None:
            return
        data = json.dumps(msg)
        for ws in list(self.clients):
            asyncio.run_coroutine_threadsafe(self._send_to(ws, data), self.loop)

    async def _send_to(self, ws: WebSocket, data: str) -> None:
        try:
            await ws.send_text(data)
        except (RuntimeError, WebSocketDisconnect):  # the page is gone
            self.clients.discard(ws)

    def notify(self, msg: Message) -> None:
        """News about the shared voice: PC page and phones."""
        self.send(msg)
        for emit in list(self.phones):
            emit(msg)

    def voice(self) -> str | None:
        return self.engine.tts.voice if self.engine else None

    def voice_list(self) -> list[Message]:
        return [
            {"id": vid, "label": v["label"], "desc": v["desc"], "kind": v["kind"]}
            for vid, v in self.voices.items()
        ]

    def hello(self) -> Message:
        return {
            "type": "hello",
            "status": self.status,
            "voices": self.voice_list(),
            "voice": self.voice(),
            "styles": [*voice_library.STYLES, "custom"],
            "settings": self.settings,
        }

    def mood_status(self) -> Message:
        return {
            "type": "mood_status",
            "status": self.mood.status,
            "msg": self.mood.msg,
        }

    # ---------- commands of a page ----------
    async def command(self, engine: HudEngine, msg: Message) -> None:
        kind = msg.get("type")
        if kind == "on":
            await engine.set_listening(True)
        elif kind == "off":
            await engine.set_listening(False)
        elif kind == "say":
            mood_style = str(msg.get("mood_style") or "")[:MAX_MOOD_STYLE]
            text, lang = msg.get("text", ""), msg.get("lang")
            engine.say(msg.get("id"), text, lang, mood_style)
        elif kind == "stop":
            await engine.interrupt()
        elif kind == "settings":
            changes = msg.get("settings", {})
            self.run_task(self.apply_settings(engine, changes), "settings")

    async def apply_settings(self, engine: HudEngine, changes: Message) -> None:
        self.settings.update(changes)
        numbers, bad = parse_numbers(changes)
        engine.apply_numbers(numbers)
        if "stop_words" in changes:
            words = str(changes["stop_words"]).lower().split(",")
            engine.stop_words = [w.strip() for w in words if w.strip()]
        if "mood" in changes:
            self.run_task(self.switch_mood(engine, bool(changes["mood"])), "mood")
        await self._apply_voice(engine, changes)
        if bad:
            raise ValueError("not a number: " + ", ".join(bad))

    async def _apply_voice(self, engine: HudEngine, changes: Message) -> None:
        tts, style_changed = engine.tts, False
        if "style" in changes or "style_text" in changes:
            style = self.settings.get("style", "neutral")
            if style == "custom":
                words = self.settings.get("style_text", "")
            else:
                words = voice_library.STYLES.get(style, "")
            style_changed = words != tts.style
            tts.style = words
        current = self.requested_voice or tts.voice
        wanted = next_voice(current, changes.get("voice"), style_changed)
        if wanted and wanted in tts.voices:
            await self._load_voice(engine, wanted)

    async def _load_voice(self, engine: HudEngine, name: str) -> None:
        tts = engine.tts
        self.requested_voice = name
        self.notify(voice_message(name, None, "loading voice..."))
        loop = asyncio.get_running_loop()
        try:
            await self._learn_ref_text(engine, name)
            await loop.run_in_executor(engine.tts_pool, tts.set_voice, name)
        except Exception as ex:
            log(f"voice {name} error:", repr(ex))
            if self.requested_voice == name:  # else a newer one is on its way
                self.requested_voice = tts.voice
            self.notify(voice_message(tts.voice, False, (str(ex) or repr(ex))[:200]))
            return
        self.notify(voice_message(tts.voice, True, "ready"))

    async def _learn_ref_text(self, engine: HudEngine, name: str) -> None:
        """Read once what a clip says: that makes a better clone."""
        voice = engine.tts.voices[name]
        if voice["kind"] != "clone" or voice.get("ref_text"):
            return
        sound = voice_library.clip_opening(voice)
        text, _ = await asyncio.to_thread(engine.ears.stt.transcribe, sound)
        voice_library.remember_ref_text(voice, text)

    async def switch_mood(self, engine: HudEngine, on: bool) -> None:
        mood = self.mood
        if on == mood.wanted and mood.status != "error":
            return
        mood.wanted = on
        if on:
            self.notify({"type": "mood_status", "status": "loading", "msg": ""})
            # can be a long download: not in the voice thread
            await asyncio.to_thread(mood.prepare)
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(engine.tts_pool, mood.switch)
        log("mood:", mood.status, mood.msg)
        self.notify(self.mood_status())

    # ---------- voice manager ----------
    def edit_voice(
        self, engine: HudEngine, action: str, vid: str, label: str
    ) -> Message:
        current = self.requested_voice or engine.tts.voice
        result = voice_library.edit_clip(self.voices, vid, action, label, current)
        if result["ok"]:
            self.notify({"type": "voices", "voices": self.voice_list()})
        return result

    async def add_clip(self, data: bytes, name: str) -> Message:
        """Raises ClipError when the file cannot become a voice."""
        vid, voice = await asyncio.to_thread(voice_library.save_clip, data, name)
        self.voices[vid] = voice
        self.notify({"type": "voices", "voices": self.voice_list()})
        file = vid.removeprefix("clip_") + ".wav"
        return {"ok": True, "id": vid, "label": voice["label"], "file": file}
