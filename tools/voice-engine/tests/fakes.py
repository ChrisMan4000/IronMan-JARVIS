"""Small stand-ins for microphone, voice, Whisper, VAD and LLM: no GPU needed."""

import asyncio
import contextlib
import io
import time

import numpy as np
import soundfile as sf
from jarvis_voice.audio import Player
from jarvis_voice.engine import Ears

CFG = {
    "vad": {
        "threshold": 0.5,
        "barge_in_threshold": 0.8,
        "barge_in_min_ms": 96,
        "end_silence_ms": 96,
        "min_utterance_ms": 64,
        "echo_ratio": 0,
    },
    "llm": {"system_prompt": "sys"},
}
SILENCE = np.zeros(512, np.float32)


async def until(condition, limit=5.0):
    """Wait for a condition; a regression fails the test instead of hanging it."""

    async def poll():
        while not condition():
            await asyncio.sleep(0.002)

    await asyncio.wait_for(poll(), limit)


class FakeLLM:
    reasoning_chars = 0

    def __init__(self, text, delay=0.02):
        self.text, self.delay, self.done_at, self.calls = text, delay, None, 0

    async def stream(self, messages):
        self.calls += 1
        for w in self.text.split(" "):
            await asyncio.sleep(self.delay)
            yield w + " "
        self.done_at = time.perf_counter()


class FakeTTS:
    """error = raised for every text that contains bad_word."""

    def __init__(self, chunks=1, sec=0.01):
        self.voices = {
            "jarvis": {"kind": "design", "aliases": ["standard"]},
            "mine": {"kind": "clone", "ref_text": "x", "aliases": ["my voice"]},
        }
        for name, voice in self.voices.items():
            voice["label"], voice["desc"] = name.upper(), name
        self.voice, self.style = "jarvis", ""
        self.temperature, self.chunk = 0.9, 8
        self.chunks, self.sec = chunks, sec
        self.chunks_made = 0
        self.spoken = []  # (text, mood style)
        self.bad_word = None

    def set_voice(self, name):
        if name == "broken":
            raise RuntimeError("no such recording")
        self.voice = name

    def stream(self, text, lang="en", mood_style=""):
        if self.bad_word and self.bad_word in text:
            raise RuntimeError("out of memory")
        self.spoken.append((text, mood_style))
        samples = 2400 * max(1, len(text) // 10)
        for _ in range(self.chunks):
            time.sleep(self.sec)
            self.chunks_made += 1
            yield np.full(samples, 0.1, dtype=np.float32), 24000

    def synth(self, text, lang="en"):
        return next(self.stream(text, lang))


class FakeSTT:
    def __init__(self, text):
        self.text, self.error = text, None

    def transcribe(self, audio):
        if self.error:
            raise self.error
        return self.text, "en"


class FakeVAD:
    def __init__(self):
        self.p = 0.0

    def prob(self, frame):
        return self.p


class FakeMic:
    """Silent until something is put in the queue; an exception ends it."""

    def __init__(self):
        self.queue = asyncio.Queue()

    async def frames(self):
        while True:
            item = await self.queue.get()
            if isinstance(item, Exception):
                raise item
            yield item


class DrainPlayer(Player):
    """Player without a sound card: a background task pulls the audio."""

    def __init__(self):
        super().__init__(real=False)
        self.heard = []

    async def drain(self):
        while True:
            if self.pull(480)[0].any():
                self.heard.append(self.gen)
            await asyncio.sleep(0.01)


@contextlib.asynccontextmanager
async def playing(player):
    task = asyncio.create_task(player.drain())
    try:
        yield
    finally:
        task.cancel()


def ears(text="hello"):
    return Ears(FakeMic(), FakeVAD(), FakeSTT(text))


async def talk_over(engine, frames=4):
    """The user talks long enough to pause Jarvis, then is quiet: the check runs."""
    engine.ears.vad.p = 0.95
    for _ in range(frames):
        await engine.on_frame(SILENCE)
    engine.ears.vad.p = 0.0
    for _ in range(4):
        await engine.on_frame(SILENCE)
    await engine.check_task


def sound(seconds, channels=2, sr=8000):
    """A WAV file."""
    data = io.BytesIO()
    tone = 0.25 * np.sin(np.arange(int(seconds * sr)) / 5)
    sf.write(data, np.stack([tone] * channels, axis=1), sr, format="WAV")
    return data.getvalue()
