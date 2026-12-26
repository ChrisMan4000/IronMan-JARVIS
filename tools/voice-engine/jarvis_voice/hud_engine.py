"""The engine of one HUD page (PC or phone): what it hears goes to the page, and the
page says what to speak. The HUD keeps its own brain."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np

from .audio import MIC_SR, Player
from .chunker import split_text
from .config import Config
from .engine import SYNTHESIS, Answer, Ears, Engine, Heard, State, TurnStats, level
from .interfaces import Audio, Message, TextToSpeech
from .logs import log
from .mood import Mood, MoodReading
from .spectrum import spectrum

LEVEL_S = 0.06  # time between two loudness messages
MIC_TAIL = 1536  # microphone samples in one spectrum
KEPT_SILENCE_MS = 100  # the mood reader gets this much of the silence at the end
HUD_STATES = {
    State.LISTENING: "listening",
    State.SPEAKING: "speaking",
    State.PROCESSING: "thinking",
    State.GENERATING: "thinking",
    State.INTERRUPTED: "listening",
    State.IDLE: "idle",
}


def _set_volume(engine: HudEngine, percent: float) -> None:
    engine.player.gain = max(0.0, min(1.5, percent / 100))


def _set_temperature(engine: HudEngine, temperature: float) -> None:
    engine.tts.temperature = temperature


def _set_chunk(engine: HudEngine, chunk: int) -> None:
    engine.tts.chunk = chunk


def _set_echo(engine: HudEngine, ratio: float) -> None:
    engine.echo.ratio = ratio


def _set_barge_ms(engine: HudEngine, ms: int) -> None:
    engine.barge_ms = ms


# The number settings of the page: how each is read, and what it changes.
NUMBERS: dict[str, tuple[Callable[[Any], float], Callable[[HudEngine, Any], None]]] = {
    "volume": (float, _set_volume),
    "temperature": (float, _set_temperature),
    "echo": (float, _set_echo),
    "chunk": (int, _set_chunk),
    "barge_ms": (int, _set_barge_ms),
}


def parse_numbers(changes: Message) -> tuple[dict[str, float], list[str]]:
    """The number settings in a message, and the names of those that are not numbers."""
    values, bad = {}, []
    for name, (convert, _apply) in NUMBERS.items():
        if name in changes:
            try:
                values[name] = convert(changes[name])
            except (TypeError, ValueError, OverflowError):
                bad.append(name)
    return values, bad


def voice_message(voice: str | None, ok: bool | None, msg: str) -> Message:
    """ok = None: still loading. The HUD shows msg as an error when ok is False."""
    return {"type": "voice", "voice": voice, "ok": ok, "msg": msg}


class HudEngine(Engine):
    def __init__(
        self,
        cfg: Config,
        player: Player,
        tts: TextToSpeech,
        ears: Ears,
        send: Callable[[Message], None],
        tts_pool: ThreadPoolExecutor | None = None,
        mood: Mood | None = None,
    ) -> None:
        super().__init__(cfg, player, tts, ears, log=log, tts_pool=tts_pool)
        self.send = send
        self.mood = mood
        self.listening = False  # the page has its microphone switched on
        self.send_spectrum = False  # of the one voice that is active (PC page only)
        self.hearing = False  # Jarvis is paused because somebody talks over him
        self.answer: Answer | None = None  # the "say" being spoken now
        self.broken: set[str] = set()  # parts whose last job failed
        self.mic_tail = np.zeros(MIC_TAIL, np.float32)
        self._level_sent = 0.0

    # ---------- news for the page ----------
    def _state_changed(self, state: State) -> None:
        name = HUD_STATES[state]
        if not self.listening and name != "speaking":
            name = "idle"
        self.send({"type": "state", "state": name})

    def _on_failure(self, part: str, ex: Exception) -> None:
        super()._on_failure(part, ex)
        self.broken.add(part)
        text = f"{part} failed: {ex}"[:200]
        self.send(voice_message(self.tts.voice, False, text))

    def _on_success(self, part: str) -> None:
        if part in self.broken:
            self.broken.remove(part)
            if not self.broken:
                self.send(voice_message(self.tts.voice, True, "ready"))

    def _send_levels(self, frame: Audio) -> None:
        now = time.monotonic()
        if now - self._level_sent <= LEVEL_S:
            return
        self._level_sent = now
        mic, out = round(level(frame), 4), round(self.player.level, 4)
        self.send({"type": "lvl", "mic": mic, "out": out})

    def _send_spectrum(self, frame: Audio) -> None:
        self.mic_tail = np.concatenate([self.mic_tail, frame])[-MIC_TAIL:]
        if self.player.busy() and not self.player.paused:
            source, db = "out", spectrum(self.player.tail, self.player.sr)
        elif self.listening:
            source, db = "mic", spectrum(self.mic_tail, MIC_SR)
        else:
            return
        self.send({"type": "spec", "src": source, "db": db})

    def _tell_hearing(self) -> None:
        """Paused: the HUD shows the microphone at once, not only after Whisper has
        checked the words."""
        paused = bool(self.player.paused)
        if paused == self.hearing:
            return
        self.hearing = paused
        # not busy = really interrupted: the HUD stays on listening
        if paused or self.player.busy():
            self.send({"type": "hearing", "on": paused})

    # ---------- wishes of the page ----------
    async def set_listening(self, on: bool) -> None:
        self.listening = on
        if on:
            self.state = State.LISTENING
        elif self.responding():
            await self.interrupt()
        # also without a change of state: the page waits for this answer
        self.send({"type": "state", "state": "listening" if on else "idle"})

    def apply_numbers(self, values: dict[str, float]) -> None:
        """Number settings as parse_numbers() returns them."""
        for name, value in values.items():
            _convert, apply = NUMBERS[name]
            apply(self, value)

    # ---------- ears ----------
    def responding(self) -> bool:
        speaking = self.answer is not None and super().responding()
        return speaking or self.player.busy()

    async def on_frame(self, frame: Audio) -> None:
        self._send_levels(frame)
        if self.send_spectrum:
            self._send_spectrum(frame)
        if not self.listening and not self.responding():
            self.in_speech, self.utterance = False, []
            return
        await super().on_frame(frame)
        self._tell_hearing()

    async def interrupt(self) -> None:
        await super().interrupt()
        self.send({"type": "barge"})

    async def _understand(self, heard: Heard, stats: TurnStats) -> None:
        """Words and mood come from the same sound, at the same time."""
        _, heard.mood = await asyncio.gather(
            super()._understand(heard, stats), self._read_mood(heard.audio)
        )

    async def _read_mood(self, audio: Audio | None) -> MoodReading | None:
        """Never in the way of the question: no mood on any problem."""
        if audio is None or self.mood is None or self.mood.model is None:
            return None
        silence_s = (self.end_ms - KEPT_SILENCE_MS) / 1000
        try:
            return await asyncio.to_thread(self.mood.read, audio, silence_s)
        except Exception as ex:
            self.log("mood error:", repr(ex))
            return None

    def _on_stop_word(self, text: str) -> None:
        self.send({"type": "stopword", "text": text})

    async def _on_words(self, gen: int, heard: Heard, stats: TurnStats) -> None:
        self.state = State.LISTENING
        msg: Message = {"type": "heard", "text": heard.text, "lang": heard.lang or "en"}
        if heard.mood:
            msg["mood"] = heard.mood
        self.send(msg)

    # ---------- mouth ----------
    def say(
        self, say_id: object, text: str, lang: str | None, mood_style: str = ""
    ) -> None:
        self.gen += 1
        self.player.stop(self.gen)
        answer = Answer(self.gen, lang or "en", mood_style=mood_style)
        self.answer = answer
        self.task = asyncio.create_task(self._say(answer, text))
        # a callback also runs for a task that was cancelled before its first step:
        # the page always gets its "said"
        self.task.add_done_callback(lambda _: self._said(say_id, answer))

    async def _say(self, answer: Answer, text: str) -> None:
        try:
            await self._speak_pieces(answer, split_text(text))
        except Exception as ex:
            self._on_failure(SYNTHESIS, ex)

    def _said(self, say_id: object, answer: Answer) -> None:
        if self.answer is answer:  # not when a newer "say" has taken over
            self.answer = None
        interrupted = answer.gen != self.gen
        self.send({"type": "said", "id": say_id, "interrupted": interrupted})
        if not interrupted:
            self.state = State.LISTENING
