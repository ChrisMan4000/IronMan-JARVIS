"""Phone page: microphone pieces from the socket, sound back in real time, stop and pause at once."""
import asyncio

import numpy as np
from jarvis_voice.audio import OUT_SR
from jarvis_voice.phone import PhoneMic, PhonePlayer


def test_mic_cuts_frames_for_the_vad():
    async def go():
        mic = PhoneMic()
        mic.feed(np.full(700, 16384, "<i2").tobytes() + b"\x00")      # a broken half sample at the end is ignored
        mic.feed(np.full(400, 16384, "<i2").tobytes())
        assert mic.queue.qsize() == 2 and len(mic.rest) == 1100 - 1024
        f = mic.queue.get_nowait()
        assert len(f) == 512 and f.dtype == np.float32 and abs(f[0] - 0.5) < 1e-6

    asyncio.run(go())


def test_player_sends_pauses_and_flushes():
    async def go():
        sent = []
        p = PhonePlayer(sent.append)
        t = asyncio.create_task(p.pump())
        p.play(0, np.full(OUT_SR, 0.5, np.float32), OUT_SR)
        p.finish(0)
        await asyncio.sleep(0.2)
        n = sum(isinstance(x, bytes) for x in sent)
        assert 2 <= n <= 8 and p.busy()                                # real time, not all at once
        p.paused = True
        await asyncio.sleep(0.1)
        assert sent[-1] == {"type": "pause"}
        p.stop(1)
        assert sent[-1] == {"type": "flush"} and not p.busy()
        assert not p.play(0, np.ones(100, np.float32), OUT_SR)          # sound of the old answer never plays
        t.cancel()

    asyncio.run(go())
