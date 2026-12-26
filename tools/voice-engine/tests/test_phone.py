"""Phone page: microphone pieces from the socket, sound back in real time, stop and
pause at once."""

import asyncio
from types import SimpleNamespace

import numpy as np
import pytest
from fakes import until
from jarvis_voice import audio, phone
from jarvis_voice.audio import OUT_SR
from jarvis_voice.phone import STEP_S, PhoneMic, PhonePlayer


def test_mic_cuts_frames_for_the_vad():
    mic = PhoneMic()
    # a broken half sample at the end is ignored
    mic.feed(np.full(700, 16384, "<i2").tobytes() + b"\x00")
    mic.feed(np.full(400, 16384, "<i2").tobytes())
    assert mic.queue.qsize() == 2 and len(mic.rest) == 1100 - 1024
    f = mic.queue.get_nowait()
    assert len(f) == 512 and f.dtype == np.float32 and abs(f[0] - 0.5) < 1e-6


class Clock:
    """Time that only moves when pump() sleeps; it stops there after `steps`."""

    def __init__(self):
        self.now, self.steps = 100.0, 0

    def monotonic(self):
        return self.now

    async def sleep(self, seconds):
        while self.steps <= 0:
            await asyncio.sleep(0.001)
        self.steps -= 1
        self.now += seconds


@pytest.mark.asyncio
async def test_player_sends_pauses_and_flushes(monkeypatch):
    clock, sent = Clock(), []
    monkeypatch.setattr(audio, "time", clock)
    monkeypatch.setattr(phone, "time", clock)
    monkeypatch.setattr(phone, "asyncio", SimpleNamespace(sleep=clock.sleep))
    p = PhonePlayer(sent.append)
    p.play(0, np.full(OUT_SR, 0.5, np.float32), OUT_SR)
    p.finish(0)
    task = asyncio.create_task(p.pump())
    clock.steps = 5
    await until(lambda: clock.steps == 0)
    await until(lambda: len(sent) == 6)
    assert all(len(x) == int(OUT_SR * STEP_S) * 2 for x in sent)
    assert clock.now == pytest.approx(100 + 5 * STEP_S)  # real time, not all at once
    assert p.busy()
    p.paused = True
    clock.steps = 3
    await until(lambda: clock.steps == 0)
    assert sent[6:] == [{"type": "pause"}]
    p.stop(1)
    assert sent[-1] == {"type": "flush"} and not p.busy()
    # sound of the old answer never plays
    assert not p.play(0, np.ones(100, np.float32), OUT_SR)
    task.cancel()
