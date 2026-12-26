"""Mood next to Whisper: sent with the words, never in the way of them."""

import io

import numpy as np
import pytest
import soundfile as sf
from fakes import CFG, DrainPlayer, FakeTTS, ears
from jarvis_voice.engine import Heard
from jarvis_voice.hud_engine import HudEngine
from jarvis_voice.mood import LABELS, Mood, decode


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
    parts = DrainPlayer(), FakeTTS(), ears("how are you")
    return HudEngine(CFG, *parts, sent.append, mood=mood), sent


def heard(sent):
    return [m for m in sent if m["type"] == "heard"][0]


@pytest.mark.asyncio
async def test_mood_goes_out_with_the_words():
    m = Mood()
    m.model = FakeModel(LABELS.index("sad"))
    e, sent = engine(m)
    await e.start_turn(audio=np.zeros(32000, np.float32))
    assert (
        heard(sent)["mood"] == {"mood": "sad", "score": 0.9}
        and heard(sent)["text"] == "how are you"
    )
    assert m.model.n == 32000  # CFG: 96 ms end silence, nothing to cut


@pytest.mark.asyncio
async def test_no_mood_when_off_short_or_broken():
    m = Mood()
    e, sent = engine(m)
    await e.start_turn(audio=np.zeros(32000, np.float32))
    assert "mood" not in heard(sent)
    m.model = FakeModel(0)
    assert m.read(np.zeros(8000, np.float32)) is None
    m.model.generate = lambda *a, **k: 1 / 0
    e, sent = engine(m)
    await e.start_turn(audio=np.zeros(32000, np.float32))
    assert "mood" not in heard(sent) and heard(sent)["text"]


@pytest.mark.asyncio
async def test_mood_of_a_sentence_said_over_jarvis():
    m = Mood()
    m.model = FakeModel(LABELS.index("angry"))
    e, sent = engine(m)
    await e._turn(e.gen, Heard(np.zeros(32000, np.float32), "wait a moment", "en"))
    assert heard(sent)["mood"]["mood"] == "angry"
    assert heard(sent)["text"] == "wait a moment"  # not read by Whisper again


def test_silence_at_the_end_is_cut():
    m = Mood()
    m.model = FakeModel(3)
    m.read(np.zeros(32000, np.float32), 0.5)
    assert m.model.n == 24000


def test_browser_clip_is_decoded():
    b = io.BytesIO()
    sf.write(
        b, np.sin(np.arange(48000) / 20).astype(np.float32) * 0.5, 48000, format="WAV"
    )
    a = decode(b.getvalue())
    assert abs(len(a) - 16000) < 50 and 0.4 < a.max() < 0.6


def test_switch_on_reports_a_failure_and_off_clears_it(monkeypatch):
    m = Mood()
    monkeypatch.setattr(m, "_gpu_mb", lambda: 0)
    monkeypatch.setattr(m, "_load", lambda: 1 / 0)
    m.wanted = True
    m.switch()
    assert m.status == "error" and "zero" in m.msg
    monkeypatch.setattr(m, "_load", lambda: FakeModel(0))
    m.switch()
    assert m.status == "ready" and m.model
    m.model = None
    m.wanted = False
    m.switch()
    assert (m.status, m.msg) == ("off", "")
