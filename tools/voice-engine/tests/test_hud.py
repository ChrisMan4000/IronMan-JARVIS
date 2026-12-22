import asyncio

import numpy as np
import pytest

from jarvis_voice.engine import State
from jarvis_voice.hud_server import HudEngine
from test_voice import CFG, DrainPlayer, FakeSTT, FakeTTS, FakeVAD


def make():
    msgs = []
    p = DrainPlayer()
    e = HudEngine(CFG, None, p, FakeVAD(), FakeSTT("hello"), FakeTTS(), None, msgs.append)
    e.log = lambda *a: None
    return e, p, msgs


@pytest.mark.asyncio
async def test_say_then_said():
    e, p, msgs = make()
    d = asyncio.create_task(p.drain())
    e.listening = True
    e.say(1, "Hello sir. All systems are online.", "en")
    await e.task
    assert {"type": "said", "id": 1, "interrupted": False} in msgs
    assert any(m.get("state") == "speaking" for m in msgs)
    d.cancel()


@pytest.mark.asyncio
async def test_user_barges_in_hud_gets_barge_and_heard():
    e, p, msgs = make()
    d = asyncio.create_task(p.drain())
    e.listening = True
    e.say(2, "One two three four five six seven eight nine ten. " * 3, "en")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    f = np.zeros(512, np.float32)
    e.vad.p = 0.95
    for _ in range(4):
        await e.on_frame(f)
    e.vad.p = 0.0
    e.stt.text = "what time is it"
    for _ in range(4):
        await e.on_frame(f)
    await e.check_task
    await e.task
    kinds = [m["type"] for m in msgs]
    assert "barge" in kinds and {"type": "said", "id": 2, "interrupted": True} in msgs
    assert {"type": "heard", "text": "what time is it", "lang": "en"} in msgs
    d.cancel()


@pytest.mark.asyncio
async def test_stop_word_and_off_ignores_mic():
    e, p, msgs = make()
    e.listening = True
    await e.start_turn(text="Thanks!")
    assert any(m["type"] == "stopword" for m in msgs) and not any(m["type"] == "heard" for m in msgs)
    e.listening = False
    e.vad.p = 0.95
    for _ in range(30):
        await e.on_frame(np.zeros(512, np.float32))
    assert not e.in_speech


def test_edit_clip_rename_delete_and_guards(tmp_path):
    from jarvis_voice.hud_server import edit_clip
    w = tmp_path / "bob.wav"
    w.write_bytes(b"RIFF")
    vs = {"clip_bob": {"kind": "clone", "ref_audio": str(w), "label": "BOB"},
          "jarvis": {"kind": "design", "label": "JARVIS"},
          "clip_far": {"kind": "clone", "ref_audio": str(tmp_path.parent / "far.wav"), "label": "FAR"}}
    assert not edit_clip(vs, "jarvis", "delete", home=tmp_path)["ok"]
    assert not edit_clip(vs, "clip_far", "delete", home=tmp_path)["ok"]          # outside the voices folder
    assert not edit_clip(vs, "clip_bob", "rename", "<>", home=tmp_path)["ok"]
    assert edit_clip(vs, "clip_bob", "rename", "Uncle Bob", home=tmp_path)["ok"]
    assert vs["clip_bob"]["label"] == "UNCLE BOB" and "Uncle Bob" in (tmp_path / "bob.json").read_text("utf-8")
    assert not edit_clip(vs, "clip_bob", "delete", current="clip_bob", home=tmp_path)["ok"]
    assert edit_clip(vs, "clip_bob", "delete", current="jarvis", home=tmp_path)["ok"]
    assert "clip_bob" not in vs and not w.exists() and not (tmp_path / "bob.json").exists()

def test_spectrum_finds_the_tone():
    from jarvis_voice.hud_server import SPEC_HI, SPEC_LO, SPEC_N, spectrum
    for hz, sr, n in ((200, 48000, 4096), (3000, 48000, 4096), (440, 16000, 1536)):
        db = spectrum((0.1 * np.sin(2 * np.pi * hz * np.arange(n) / sr)).astype(np.float32), sr)
        top = SPEC_LO * (SPEC_HI / SPEC_LO) ** (int(np.argmax(db)) / (SPEC_N - 1))
        assert len(db) == SPEC_N and abs(top / hz - 1) < 0.06


@pytest.mark.asyncio
async def test_spectrum_of_the_active_voice_only():
    e, p, msgs = make()
    e.listening = True
    await e.on_frame(np.zeros(512, np.float32))
    assert not any(m["type"] == "spec" for m in msgs)      # off by default (phones)
    e.spec = True
    await e.on_frame(np.zeros(512, np.float32))
    assert [m["src"] for m in msgs if m["type"] == "spec"] == ["mic"]
    p.play(p.gen, np.ones(4800, np.float32), 24000)
    await e.on_frame(np.zeros(512, np.float32))
    assert [m["src"] for m in msgs if m["type"] == "spec"] == ["mic", "out"]


@pytest.mark.asyncio
@pytest.mark.parametrize("words,echo", [("what time is it", False), ("one two three", True)])
async def test_talking_over_jarvis_shows_the_microphone_at_once(words, echo):
    e, p, msgs = make()
    e.spec = True
    d = asyncio.create_task(p.drain())
    e.listening = True
    e.say(3, "One two three four five six seven eight nine ten. " * 3, "en")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    f = np.zeros(512, np.float32)
    e.vad.p = 0.95
    e.stt.text = words
    while not p.paused:
        await e.on_frame(f)
    assert {"type": "hearing", "on": True} in msgs and not any(m["type"] == "barge" for m in msgs)
    msgs.clear()
    await e.on_frame(f)
    assert [m["src"] for m in msgs if m["type"] == "spec"] == ["mic"]
    e.vad.p = 0.0
    while e.check_task is None:
        await e.on_frame(f)
    await e.check_task
    await e.on_frame(f)
    assert ({"type": "hearing", "on": False} in msgs) == echo      # only an echo gives the box back to Jarvis
    await e.interrupt()
    d.cancel()
