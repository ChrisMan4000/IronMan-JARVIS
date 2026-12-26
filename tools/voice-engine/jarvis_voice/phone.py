"""Ears and mouth of the phone page (through tools/gateway.py): same engine, but the
sound comes and goes over the socket."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable

import numpy as np

from .audio import BUSY_S, OUT_SR, Mic, Player
from .interfaces import Message

STEP_S = 0.04  # one piece of sound to the phone
# network + cushion in hud-phone-audio.js: the phone still plays this long after the
# last piece was sent
LAG_S = 0.4
MAX_BEHIND_S = 0.5  # after a longer jam the lost time is not made up


class PhoneMic(Mic):
    """16 kHz 16-bit pieces from the phone. Its own echo canceller has already run."""

    def feed(self, data: bytes) -> None:
        samples = np.frombuffer(data[: len(data) // 2 * 2], "<i2")
        for frame in self._cut(samples.astype(np.float32) / np.float32(32768)):
            self._put(frame)


class PhonePlayer(Player):
    """Player without a sound card: pump() takes the sound in real time, so cushion,
    pause, stop and echo guess work as on the PC."""

    def __init__(self, emit: Callable[[Message | bytes], None]) -> None:
        super().__init__(real=False)
        self.emit = emit

    def stop(self, new_gen: int) -> None:
        super().stop(new_gen)
        self.emit({"type": "flush"})

    def busy(self) -> bool:
        with self.lock:
            return (
                bool(self.pieces) or time.monotonic() - self.last_out < BUSY_S + LAG_S
            )

    async def pump(self) -> None:
        samples, due, paused = int(OUT_SR * STEP_S), time.monotonic(), False
        while True:
            if self.paused != paused:
                paused = self.paused
                self.emit({"type": "pause" if paused else "play"})
            sound, has_sound = self.pull(samples)
            if has_sound:
                self.emit((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
            due = max(due + STEP_S, time.monotonic() - MAX_BEHIND_S)
            await asyncio.sleep(max(0.0, due - time.monotonic()))
