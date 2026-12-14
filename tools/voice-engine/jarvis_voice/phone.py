"""Ears and mouth of the phone page (through tools/gateway.py): same engine, but the sound comes and goes over the socket."""
import asyncio
import time

import numpy as np

from .audio import FRAME, OUT_SR, Mic, Player

STEP_S = 0.04      # one piece of sound to the phone
LAG_S = 0.4        # network + cushion in hud-phone-audio.js: the phone still plays this long after the last piece was sent


class PhoneMic(Mic):
    """16 kHz 16-bit pieces from the phone. Its own echo canceller has already run."""

    def __init__(self):
        super().__init__()
        self.queue = asyncio.Queue(maxsize=200)

    def feed(self, data):
        x = np.frombuffer(data[: len(data) // 2 * 2], "<i2").astype(np.float32) / 32768
        x = np.concatenate([self.rest, x])
        while len(x) >= FRAME:
            self._put(x[:FRAME])
            x = x[FRAME:]
        self.rest = x


class PhonePlayer(Player):
    """Player without a sound card: pump() takes the sound in real time, so cushion, pause, stop and echo guess work as on the PC."""

    def __init__(self, emit):
        super().__init__(real=False)
        self.emit = emit

    def stop(self, new_gen):
        super().stop(new_gen)
        self.emit({"type": "flush"})

    def busy(self):
        with self.lock:
            return bool(self.q) or (time.monotonic() - self.last_out) < 0.15 + LAG_S

    async def pump(self):
        n, t, paused = int(OUT_SR * STEP_S), time.monotonic(), False
        while True:
            if self.paused != paused:
                paused = self.paused
                self.emit({"type": "pause" if paused else "play"})
            before, self.last_out = self.last_out, -1.0        # pull() sets it when there was sound
            x = self.pull(n)
            if self.last_out < 0:
                self.last_out = before
            else:
                self.emit((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
            t = max(t + STEP_S, time.monotonic() - 0.5)
            await asyncio.sleep(max(0.0, t - time.monotonic()))
