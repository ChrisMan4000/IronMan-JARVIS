"""Full-duplex ears and mouth with true barge-in. What happens with the words that
were heard is up to the subclass: ChatEngine (terminal) or HudEngine (HUD service).

States: IDLE -> LISTENING -> PROCESSING (STT) -> GENERATING -> SPEAKING -> LISTENING
Any time while PROCESSING/GENERATING/SPEAKING: user speech -> INTERRUPTED:
  1. generation id += 1 (all audio/text of the old answer becomes stale)
  2. speaker queue emptied at once
  3. answer task cancelled (TTS loop stops)
"""

from __future__ import annotations

import asyncio
import re
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from enum import Enum

import numpy as np

from .audio import Player
from .config import Config
from .echo import EchoGuard
from .interfaces import (
    Audio,
    AudioChunk,
    MicFrames,
    SpeechToText,
    TextToSpeech,
    VoiceActivity,
)
from .mood import MoodReading
from .speakable import expand

FRAME_MS = 32
MAX_CHECK_MS = 3000  # talking over Jarvis longer than this is checked at once
VOICE_LOG_S = 0.5  # at most one "voice while speaking" log line per this time
STOP_WORDS = ["thanks", "thank you", "danke", "stop", "stopp"]
RECOGNITION, SYNTHESIS = "speech recognition", "speech synthesis"


class State(Enum):
    IDLE = "IDLE"
    LISTENING = "LISTENING"
    PROCESSING = "PROCESSING"
    GENERATING = "GENERATING"
    SPEAKING = "SPEAKING"
    INTERRUPTED = "INTERRUPTED"


@dataclass
class Ears:
    mic: MicFrames
    vad: VoiceActivity
    stt: SpeechToText


@dataclass
class TurnStats:
    """Timing of one turn, measured from its start."""

    started: float = field(default_factory=time.perf_counter)
    stt_ms: float | None = None
    llm_first_ms: float | None = None
    tts_first_ms: float | None = None
    first_audio_ms: float | None = None

    def elapsed_ms(self) -> float:
        return (time.perf_counter() - self.started) * 1000


@dataclass
class Heard:
    """What the user said. text = None: only the sound, not read by Whisper yet."""

    audio: Audio | None = None
    text: str | None = None
    lang: str | None = None
    mood: MoodReading | None = None


@dataclass
class Answer:
    """One spoken answer; stale as soon as the engine has a newer generation id."""

    gen: int
    lang: str
    stats: TurnStats = field(default_factory=TurnStats)
    mood_style: str = ""
    failed: bool = False  # at least one piece could not be spoken


def level(sound: Audio) -> float:
    return float(np.sqrt(np.mean(sound**2)))


class Engine:
    def __init__(
        self,
        cfg: Config,
        player: Player,
        tts: TextToSpeech,
        ears: Ears,
        log: Callable[..., None] = print,
        tts_pool: ThreadPoolExecutor | None = None,
    ) -> None:
        # ONE thread for all TTS work: CUDA graphs must run in the thread that
        # captured them
        self.tts_pool = tts_pool or ThreadPoolExecutor(1, thread_name_prefix="tts")
        self.player, self.tts, self.ears, self.log = player, tts, ears, log
        v = cfg["vad"]
        self.speech_threshold = v["threshold"]
        self.barge_in_threshold = v["barge_in_threshold"]
        self.barge_ms, self.end_ms = v["barge_in_min_ms"], v["end_silence_ms"]
        self.min_ms = v["min_utterance_ms"]
        self.echo = EchoGuard(v.get("echo_ratio", 0))
        self.stop_words = [w.lower() for w in cfg.get("stop_words", STOP_WORDS)]
        self.gen = 0
        self.task: asyncio.Task[None] | None = None
        self.check_task: asyncio.Task[None] | None = None
        self._state = State.IDLE
        # the last frames before the VAD noticed speech: the start of the first word
        self.lead_in: deque[Audio] = deque(maxlen=8)
        self.utterance: list[Audio] = []  # what the user is saying now
        self.in_speech = False
        self.speech_ms = self.silence_ms = 0
        self.barged = False
        self.stats: deque[TurnStats] = deque(maxlen=100)
        self.last_stop_ms = 0.0
        self.cur_answer: list[str] = []  # the words he says, to recognise his echo
        self._voice_logged = 0.0

    # ---------- what a subclass decides ----------
    async def _on_words(self, gen: int, heard: Heard, stats: TurnStats) -> None:
        """The user said something that needs an answer."""
        raise NotImplementedError

    def _on_stop_word(self, text: str) -> None:
        self.log("  stop word: quiet")

    def _state_changed(self, state: State) -> None:
        self.log(f"[{state.value}]")

    def _on_failure(self, part: str, ex: Exception) -> None:
        self.log(f"  {part} failed: {ex!r}")

    def _on_success(self, part: str) -> None:
        """This part has just done its job."""

    # ---------- state ----------
    @property
    def state(self) -> State:
        return self._state

    @state.setter
    def state(self, state: State) -> None:
        if state != self._state:
            self._state = state
            self._state_changed(state)

    def responding(self) -> bool:
        return (self.task is not None and not self.task.done()) or self.player.busy()

    # ---------- mic loop ----------
    async def run(self) -> None:
        self.state = State.LISTENING
        async for frame in self.ears.mic.frames():
            await self.on_frame(frame)

    def _is_speech(self, frame: Audio, talking: bool) -> bool:
        """Does the user speak in this frame? Jarvis hearing himself does not count."""
        p = self.ears.vad.prob(frame)
        speech = p >= (self.barge_in_threshold if talking else self.speech_threshold)
        if not (talking and self.echo.ratio):
            return speech
        mic = level(frame)
        echo = self.echo.learn_and_estimate(mic, self.player.recent_level())
        if mic < echo * self.echo.ratio:
            speech = False
        now = time.monotonic()
        if p >= 0.5 and now - self._voice_logged > VOICE_LOG_S:
            self._voice_logged = now
            verdict = "BARGE" if speech else "ignored"
            self.log(
                f"  (voice while speaking: vad {p:.2f} mic {mic:.3f}"
                f" echo {echo:.3f} -> {verdict})"
            )
        return speech

    async def on_frame(self, frame: Audio) -> None:
        talking = self.responding()
        speech = self._is_speech(frame, talking)
        if not self.in_speech:
            if speech:
                self.in_speech, self.utterance = True, [*self.lead_in, frame]
                self.barged = False
                self.speech_ms, self.silence_ms = FRAME_MS, 0
            else:
                self.lead_in.append(frame)
            return
        self.utterance.append(frame)
        if speech:
            self.speech_ms += FRAME_MS
            self.silence_ms = 0
        else:
            self.silence_ms += FRAME_MS
        if talking and not self.barged and self.speech_ms >= self.barge_ms:
            self.barged = True  # pause at once, then check WHAT was said
            self.player.paused = True
            self.log("  (paused - was that you?)")
        too_long = self.barged and len(self.utterance) * FRAME_MS > MAX_CHECK_MS
        if self.silence_ms >= self.end_ms or too_long:
            self._end_of_speech()

    def _end_of_speech(self) -> None:
        audio = np.concatenate(self.utterance)
        if self.barged and self.responding():
            self.check_task = asyncio.create_task(self._check_barge(self.gen, audio))
        else:
            self.player.paused = False  # his answer ended while the user talked over it
            if self.speech_ms >= self.min_ms:
                self.start_turn(audio=audio)
        self.in_speech, self.barged, self.utterance = False, False, []
        self.lead_in.clear()

    # ---------- what was said ----------
    async def _transcribe(self, audio: Audio) -> tuple[str, str]:
        words = await asyncio.to_thread(self.ears.stt.transcribe, audio)
        self._on_success(RECOGNITION)
        return words

    def _is_stop(self, text: str) -> bool:
        """The whole sentence is a stop word, with or without "Jarvis" before it."""
        plain = re.sub(r"[^\w\s]", "", text.lower()).strip()
        without_name = re.sub(r"^(jarvis|ok|okay)\s+", "", plain)
        return plain in self.stop_words or without_name in self.stop_words

    def _is_echo(self, text: str) -> bool:
        said = re.findall(r"\w+", text.lower())
        own = set(re.findall(r"\w+", " ".join(self.cur_answer).lower()))
        return not said or sum(w in own for w in said) / len(said) >= 0.6

    async def _check_barge(self, gen: int, audio: Audio) -> None:
        t0 = time.perf_counter()
        try:
            text, lang = await self._transcribe(audio)
        except Exception as ex:
            self._on_failure(RECOGNITION, ex)
            self.player.paused = False
            return
        if gen != self.gen:  # switched off, or a newer answer runs already
            return
        if not self._is_stop(text) and self._is_echo(text):
            ms = (time.perf_counter() - t0) * 1000
            self.log(f"  echo ignored ({ms:.0f} ms): {text}")
            self.player.paused = False
            return
        await self.interrupt()
        self.start_turn(audio=audio, text=text, lang=lang)

    # ---------- barge-in ----------
    async def interrupt(self) -> None:
        t0 = time.perf_counter()
        self.gen += 1
        self.player.stop(self.gen)
        if self.task and not self.task.done():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        self.last_stop_ms = (time.perf_counter() - t0) * 1000
        self.state = State.INTERRUPTED
        self.log(
            "  barge-in: playback stopped + answer cancelled"
            f" in {self.last_stop_ms:.1f} ms"
        )

    # ---------- one turn ----------
    def start_turn(
        self,
        audio: Audio | None = None,
        text: str | None = None,
        lang: str | None = None,
    ) -> asyncio.Task[None]:
        self.gen += 1
        self.player.stop(self.gen)
        self.task = asyncio.create_task(self._turn(self.gen, Heard(audio, text, lang)))
        return self.task

    async def _understand(self, heard: Heard, stats: TurnStats) -> None:
        """Fill in the words when there is only sound."""
        if heard.text is None and heard.audio is not None:
            self.state = State.PROCESSING
            heard.text, heard.lang = await self._transcribe(heard.audio)
            stats.stt_ms = stats.elapsed_ms()

    async def _turn(self, gen: int, heard: Heard) -> None:
        stats = TurnStats()
        self.stats.append(stats)
        try:
            await self._understand(heard, stats)
        except Exception as ex:
            self._on_failure(RECOGNITION, ex)
            if gen == self.gen:
                self.state = State.LISTENING
            return
        if gen != self.gen:
            return
        text = heard.text = (heard.text or "").strip()
        if len(re.sub(r"\W", "", text)) < 2:
            self.state = State.LISTENING
            return
        self.log(f"YOU ({heard.lang}): {text}")
        if self._is_stop(text):  # "thanks" = stop now, say nothing
            self.state = State.LISTENING
            self._on_stop_word(text)
            return
        await self._on_words(gen, heard, stats)

    # ---------- speaking ----------
    async def _speak_pieces(self, answer: Answer, pieces: list[str]) -> None:
        self.cur_answer = list(pieces)
        self.player.played_text = []
        queue: asyncio.Queue[str | None] = asyncio.Queue()
        for piece in [*pieces, None]:
            queue.put_nowait(piece)
        await self._speak_queue(answer, queue)

    async def _speak_queue(
        self, answer: Answer, queue: asyncio.Queue[str | None]
    ) -> None:
        """Speak until None arrives. A piece that fails is left out, the rest is
        said."""
        while (piece := await queue.get()) is not None:
            try:
                await self._synth_play(answer, piece)
            except Exception as ex:
                answer.failed = True
                self._on_failure(SYNTHESIS, ex)
            if answer.gen != self.gen:
                return
        self.player.finish(answer.gen)
        while self.player.busy() and answer.gen == self.gen:
            await asyncio.sleep(0.03)
        if answer.gen != self.gen:
            return
        if self.player.gaps:
            self.log(f"  voice ran dry {self.player.gaps}x in this answer (GPU busy)")
        if not answer.failed:
            self._on_success(SYNTHESIS)

    async def _synth_play(self, answer: Answer, piece: str) -> None:
        asked = time.perf_counter()
        stats, text = answer.stats, piece
        async for pcm, sr in self._synthesize(answer, piece):
            if answer.gen != self.gen:
                return
            if stats.tts_first_ms is None:
                stats.tts_first_ms = (time.perf_counter() - asked) * 1000
                stats.first_audio_ms = stats.elapsed_ms()
                peak = float(np.abs(pcm).max(initial=0.0))
                self.log(
                    f"  first chunk: {len(pcm)} samples @ {sr} Hz, peak {peak:.2f}"
                )
            self.player.play(answer.gen, pcm, sr, text)
            text = ""  # the words belong to the first chunk of the piece
            self.state = State.SPEAKING

    async def _synthesize(
        self, answer: Answer, piece: str
    ) -> AsyncIterator[AudioChunk]:
        """The voice thread's sound for one piece; raises its error here."""
        loop = asyncio.get_running_loop()
        chunks: asyncio.Queue[AudioChunk | Exception | None] = asyncio.Queue()
        words = expand(piece, answer.lang)  # short forms, %, money said as words

        def work() -> None:  # stops at the next chunk after an interrupt
            result: Exception | None = None
            try:
                for chunk in self.tts.stream(words, answer.lang, answer.mood_style):
                    if answer.gen != self.gen:
                        break
                    loop.call_soon_threadsafe(chunks.put_nowait, chunk)
            except Exception as ex:
                result = ex
            loop.call_soon_threadsafe(chunks.put_nowait, result)

        loop.run_in_executor(self.tts_pool, work)
        while (item := await chunks.get()) is not None:
            if isinstance(item, Exception):
                raise item
            yield item
