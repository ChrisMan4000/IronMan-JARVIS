"""Mood next to Whisper: sent with the words, never in the way of them. No GPU needed."""
import asyncio

import numpy as np
import pytest

from jarvis_voice.hud_server import HudEngine, next_voice
from jarvis_voice.mood import LABELS, Mood
from test_voice import CFG, DrainPlayer, FakeSTT, FakeTTS, FakeVAD


class FakeModel:
    def __init__(self, i):
        self.i, self.n = i, 0

    def generate(self, audio, **kw):
        self.n = len(audio)
        s = [0.0] * 9
        s[self.i] = 0.9
        return [{"scores": s}]


def engine(mood):
    sent = []
    return HudEngine(CFG, None, DrainPlayer(), FakeVAD(), FakeSTT("how are you"), FakeTTS(), None, sent.append, mood), sent


def heard(sent):
    return [m for m in sent if m["type"] == "heard"][0]


@pytest.mark.asyncio
async def test_mood_goes_out_with_the_words():
    m = Mood()
    m.model = FakeModel(LABELS.index("sad"))
    e, sent = engine(m)
    await e._turn(e.gen, np.zeros(32000, np.float32), None)
    assert heard(sent)["mood"] == {"mood": "sad", "score": 0.9} and heard(sent)["text"] == "how are you"
    assert m.model.n == 32000                                    # CFG: 96 ms end silence, nothing to cut


@pytest.mark.asyncio
async def test_no_mood_when_off_short_or_broken():
    m = Mood()
    e, sent = engine(m)
    await e._turn(e.gen, np.zeros(32000, np.float32), None)
    assert "mood" not in heard(sent)
    m.model = FakeModel(0)
    assert m.read(np.zeros(8000, np.float32)) is None
    m.model.generate = lambda *a, **k: 1 / 0
    e, sent = engine(m)
    await e._turn(e.gen, np.zeros(32000, np.float32), None)
    assert "mood" not in heard(sent) and heard(sent)["text"]


@pytest.mark.asyncio
async def test_mood_of_a_sentence_said_over_jarvis():
    m = Mood()
    m.model = FakeModel(LABELS.index("angry"))
    e, sent = engine(m)
    e._barge_audio = np.zeros(32000, np.float32)
    await e._turn(e.gen, None, "wait a moment", "en")
    assert heard(sent)["mood"]["mood"] == "angry" and e._barge_audio is None


def test_silence_at_the_end_is_cut():
    m = Mood()
    m.model = FakeModel(3)
    m.read(np.zeros(32000, np.float32), 0.5)
    assert m.model.n == 24000


def test_browser_clip_is_decoded():
    import io

    import soundfile as sf

    from jarvis_voice.mood import decode
    b = io.BytesIO()
    sf.write(b, np.sin(np.arange(48000) / 20).astype(np.float32) * 0.5, 48000, format="WAV")
    a = decode(b.getvalue())
    assert abs(len(a) - 16000) < 50 and 0.4 < a.max() < 0.6


def test_style_change_while_a_voice_loads_keeps_the_new_voice():
    st = {}
    assert next_voice(st, "david", "aiden", False) == "aiden"
    st["voice"] = "aiden"                                        # still loading: the engine speaks with david
    assert next_voice(st, "david", None, True) == "aiden"
    assert next_voice(st, "david", "david", False) == "david"    # changed your mind while it loads
    assert next_voice(st, "aiden", "aiden", False) is None
    assert next_voice(st, "aiden", None, False) is None
