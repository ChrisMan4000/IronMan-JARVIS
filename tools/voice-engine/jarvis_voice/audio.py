"""Mic capture + interruptible speaker playback (sounddevice / WASAPI)."""

from __future__ import annotations

import asyncio
import threading
import time
from collections import deque
from collections.abc import AsyncIterator
from typing import Any, Protocol

import numpy as np

from .interfaces import Audio

MIC_SR, FRAME = 16000, 512  # the VAD needs exactly 512 samples
OUT_SR = 24000
CUSHION_S = 1.2  # collected before he starts talking: hides a short GPU jam (LLM busy)
TAIL = 4096  # last samples that went out, for the HUD's spectrogram
BUSY_S = 0.15  # still talking this long after the last sound


class EchoCanceller(Protocol):
    def feed_far(self, speaker: Audio) -> None: ...

    def process(self, mic: Audio) -> Audio: ...


def _device(name: str | int | None) -> str | int | None:
    if name in ("", None):
        return None
    return int(name) if str(name).isdigit() else name


def resample(x: Audio, sr_in: int, sr_out: int) -> Audio:
    if sr_in == sr_out or len(x) == 0:
        return x.astype(np.float32)
    n = int(round(len(x) * sr_out / sr_in))
    at = np.linspace(0, len(x) - 1, n)
    return np.interp(at, np.arange(len(x)), x).astype(np.float32)


class Mic:
    def __init__(
        self, device: str | int = "", aec: EchoCanceller | None = None
    ) -> None:
        self.device = _device(device)
        self.queue: asyncio.Queue[Audio] = asyncio.Queue(maxsize=200)
        self.aec = aec
        self.rest = np.zeros(0, np.float32)

    def start(self, loop: asyncio.AbstractEventLoop) -> None:
        import sounddevice as sd

        def on_sound(indata: Audio, frames: int, when: Any, status: Any) -> None:
            x = indata[:, 0].copy()
            if self.aec:
                x = self.aec.process(x)
            for frame in self._cut(x):
                loop.call_soon_threadsafe(self._put, frame)

        self.stream = sd.InputStream(
            samplerate=MIC_SR,
            channels=1,
            dtype="float32",
            blocksize=FRAME,
            device=self.device,
            callback=on_sound,
        )
        self.stream.start()

    def _cut(self, x: Audio) -> list[Audio]:
        """Whole VAD frames; what is left over waits for the next sound."""
        x = np.concatenate([self.rest, x])
        whole = len(x) // FRAME * FRAME
        self.rest = x[whole:]
        return [x[i : i + FRAME] for i in range(0, whole, FRAME)]

    def _put(self, frame: Audio) -> None:
        if self.queue.full():
            self.queue.get_nowait()
        self.queue.put_nowait(frame)

    async def frames(self) -> AsyncIterator[Audio]:
        while True:
            yield await self.queue.get()


class Player:
    """Queue of PCM pieces, each tagged with a generation id. stop() empties it at once;
    pieces from an old generation are dropped on arrival: stale audio can never play."""

    def __init__(
        self,
        device: str | int = "",
        real: bool = True,
        aec: EchoCanceller | None = None,
    ) -> None:
        self.aec = aec
        self.lock = threading.Lock()
        self.pieces: deque[tuple[Audio, str]] = deque()
        self.gen = 0
        self.position = 0
        self.level = 0.0  # recent output loudness
        self.last_out = float("-inf")  # when there was sound last
        self.tail = np.zeros(TAIL, np.float32)
        self.played_text: list[str] = []  # texts fully or partly played this generation
        # (time, loudness) of what went to the speaker
        self.out_hist: deque[tuple[float, float]] = deque(maxlen=400)
        self.paused = False
        self.filling_cushion = True  # collecting the cushion, nothing plays yet
        self.complete = False  # all audio of this answer is queued: no more waiting
        self.gaps = 0  # times the speaker ran dry in this answer
        self.gain = 1.0
        self.sr, self.channels = OUT_SR, 1
        if real:
            self._open_speaker(_device(device))

    def _open_speaker(self, device: str | int | None) -> None:
        import sounddevice as sd

        if device is None:
            # WASAPI default: native rate, no Windows resampling (HDMI/Sonos friendly)
            for api in sd.query_hostapis():
                if "WASAPI" in api["name"]:
                    device = api["default_output_device"]
                    break
        info = sd.query_devices(device, "output")
        self.sr = int(info["default_samplerate"])
        # WASAPI shared mode only accepts the device's own channel count (HDMI = 8)
        error: Exception | None = None
        for channels in dict.fromkeys([info["max_output_channels"], 2, 1]):
            try:
                self.stream = sd.OutputStream(
                    samplerate=self.sr,
                    channels=channels,
                    dtype="float32",
                    device=device,
                    latency="high",
                    callback=self._on_speaker,
                )
            except Exception as ex:
                error = ex
                continue
            self.channels = channels
            self.stream.start()
            print(f"Speaker: {info['name']} @ {self.sr} Hz, {self.channels} ch")
            return
        raise RuntimeError(f"cannot open the speaker {info['name']}") from error

    def play(self, gen: int, pcm: Audio, sr: int, text: str = "") -> bool:
        pcm = resample(np.asarray(pcm, dtype=np.float32).reshape(-1), sr, self.sr)
        with self.lock:
            if gen != self.gen:
                return False  # stale: belongs to an interrupted answer
            self.pieces.append((pcm, text))
        return True

    def stop(self, new_gen: int) -> None:
        with self.lock:
            self.gen = new_gen
            self.pieces.clear()
            self.position = 0
            self.paused = False
            self.filling_cushion, self.complete, self.gaps = True, False, 0
        self.level = 0.0
        self.last_out = float("-inf")

    def finish(self, gen: int) -> None:
        """The answer is fully queued: play the rest without waiting for a cushion."""
        with self.lock:
            if gen == self.gen:
                self.complete = True

    def busy(self) -> bool:
        with self.lock:
            return bool(self.pieces) or time.monotonic() - self.last_out < BUSY_S

    def _take(self, out: Audio) -> int:
        """Fill `out` from the queue; returns how many samples there were."""
        filled = 0
        while filled < len(out) and self.pieces:
            pcm, text = self.pieces[0]
            if self.position == 0 and text:
                self.played_text.append(text)
            n = min(len(out) - filled, len(pcm) - self.position)
            out[filled : filled + n] = pcm[self.position : self.position + n]
            filled += n
            self.position += n
            if self.position >= len(pcm):
                self.pieces.popleft()
                self.position = 0
        return filled

    def pull(self, n: int) -> tuple[Audio, bool]:
        """The next n samples for the speaker, silence where there is no sound.
        False: all of it is silence."""
        out = np.zeros(n, dtype=np.float32)
        filled = 0
        with self.lock:
            queued = sum(len(pcm) for pcm, _ in self.pieces)
            if self.complete or queued >= CUSHION_S * self.sr:
                self.filling_cushion = False
            if not self.paused and not self.filling_cushion:
                filled = self._take(out)
            if not self.pieces and not self.filling_cushion and not self.complete:
                # ran dry: refill once instead of stuttering
                self.filling_cushion = True
                self.gaps += 1
        if filled:
            self.last_out = time.monotonic()
            out *= self.gain
        if self.aec:
            self.aec.feed_far(resample(out, self.sr, MIC_SR))
        self.tail = np.concatenate([self.tail, out])[-TAIL:]
        rms = float(np.sqrt(np.mean(out**2)))
        self.level = 0.8 * self.level + 0.2 * rms
        self.out_hist.append((time.monotonic(), rms))
        return out, filled > 0

    def recent_level(self, window: float = 0.8) -> float:
        """Loudest output in the last `window` s (covers speaker/HDMI delay)."""
        since = time.monotonic() - window
        return max((rms for t, rms in list(self.out_hist) if t >= since), default=0.0)

    def _on_speaker(self, outdata: Audio, frames: int, when: Any, status: Any) -> None:
        # tiny inaudible noise (-74 dB): HDMI/NVIDIA audio goes to sleep on pure digital
        # silence and then swallows the start of speech
        noise = (np.random.random(frames).astype(np.float32) - 0.5) * 4e-4
        sound, _ = self.pull(frames)
        x = sound + noise
        outdata[:] = 0
        outdata[:, : min(2, self.channels)] = x[:, None]  # front left + right only
