"""One HUD page's engine: what it tells the page."""

import asyncio

import numpy as np
import pytest
from fakes import CFG, SILENCE, DrainPlayer, FakeTTS, ears, playing, talk_over, until
from jarvis_voice.engine import State
from jarvis_voice.hud_engine import HudEngine
from jarvis_voice.spectrum import BANDS, HIGHEST_HZ, LOWEST_HZ, spectrum

LONG = "One two three four five six seven eight nine ten. " * 3


def make(stt="hello"):
    msgs = []
    p = DrainPlayer()
    e = HudEngine(CFG, p, FakeTTS(), ears(stt), msgs.append)
    e.listening = True
    return e, p, msgs


def of_type(msgs, kind):
    return [m for m in msgs if m["type"] == kind]


@pytest.mark.asyncio
async def test_say_then_said():
    e, p, msgs = make()
    async with playing(p):
        e.say(1, "Hello sir. All systems are online.", "en")
        await e.task
    assert of_type(msgs, "said") == [{"type": "said", "id": 1, "interrupted": False}]
    states = [m["state"] for m in of_type(msgs, "state")]
    assert states == ["speaking", "listening"]
    assert not of_type(msgs, "voice")


@pytest.mark.asyncio
async def test_failed_voice_is_shown_until_it_works_again():
    e, p, msgs = make()
    e.tts.bad_word = "Hello"
    async with playing(p):
        e.say(1, "Hello sir.", "en")
        await e.task
        (trouble,) = of_type(msgs, "voice")
        assert trouble["ok"] is False and "out of memory" in trouble["msg"]
        assert of_type(msgs, "said") and e.state == State.LISTENING
        e.say(2, "Good evening.", "en")
        await e.task
    assert of_type(msgs, "voice")[-1]["ok"] is True


@pytest.mark.asyncio
async def test_failed_whisper_is_shown():
    e, _, msgs = make()
    e.ears.stt.error = RuntimeError("CUDA lost")
    await e.start_turn(audio=np.zeros(16000, np.float32))
    (trouble,) = of_type(msgs, "voice")
    assert trouble["ok"] is False and "CUDA lost" in trouble["msg"]
    assert of_type(msgs, "state")[-1]["state"] == "listening"


@pytest.mark.asyncio
async def test_stop_right_after_say_still_answers():
    e, _, msgs = make()
    e.say(7, "Hello sir.", "en")
    await e.interrupt()  # before the task had its first step
    await until(lambda: of_type(msgs, "said"))
    assert of_type(msgs, "said") == [{"type": "said", "id": 7, "interrupted": True}]


@pytest.mark.asyncio
async def test_old_answer_ending_does_not_hide_the_new_one():
    e, p, msgs = make()
    async with playing(p):
        e.say(1, LONG, "en")
        await until(lambda: e.state == State.SPEAKING)
        e.tts.sec = 0.3
        e.say(2, LONG, "en")
        await until(lambda: of_type(msgs, "said"))
        assert of_type(msgs, "said")[0]["id"] == 1
        assert e.responding()  # the second one is still being made
        await e.interrupt()


@pytest.mark.asyncio
async def test_mood_style_belongs_to_one_answer():
    pc, pc_player, _ = make()
    phone, phone_player, _ = make()
    phone.tts, phone.tts_pool = pc.tts, pc.tts_pool  # shared, as in the service
    async with playing(pc_player), playing(phone_player):
        pc.say(1, "Hello from the desk.", "en", "sad")
        phone.say(1, "Hello from the phone.", "en", "happy")
        await asyncio.gather(pc.task, phone.task)
    assert sorted(pc.tts.spoken) == [
        ("Hello from the desk.", "sad"),
        ("Hello from the phone.", "happy"),
    ]


@pytest.mark.asyncio
async def test_user_barges_in_hud_gets_barge_and_heard():
    e, p, msgs = make("what time is it")
    async with playing(p):
        e.say(2, LONG, "en")
        await until(lambda: e.state == State.SPEAKING)
        await talk_over(e)
        await e.task
    assert of_type(msgs, "barge")
    assert {"type": "said", "id": 2, "interrupted": True} in msgs
    assert {"type": "heard", "text": "what time is it", "lang": "en"} in msgs


@pytest.mark.asyncio
async def test_stop_word_and_off_ignores_mic():
    e, _, msgs = make()
    await e.start_turn(text="Thanks!")
    assert of_type(msgs, "stopword") and not of_type(msgs, "heard")
    e.listening = False
    e.ears.vad.p = 0.95
    for _ in range(30):
        await e.on_frame(SILENCE)
    assert not e.in_speech


def test_spectrum_finds_the_tone():
    for hz, sr, n in ((200, 48000, 4096), (3000, 48000, 4096), (440, 16000, 1536)):
        tone = 0.1 * np.sin(2 * np.pi * hz * np.arange(n) / sr)
        db = spectrum(tone.astype(np.float32), sr)
        top = LOWEST_HZ * (HIGHEST_HZ / LOWEST_HZ) ** (int(np.argmax(db)) / (BANDS - 1))
        assert len(db) == BANDS and abs(top / hz - 1) < 0.06


@pytest.mark.asyncio
async def test_spectrum_of_the_active_voice_only():
    e, p, msgs = make()
    await e.on_frame(SILENCE)
    assert not of_type(msgs, "spec")  # off by default (phones)
    e.send_spectrum = True
    await e.on_frame(SILENCE)
    assert [m["src"] for m in of_type(msgs, "spec")] == ["mic"]
    p.play(p.gen, np.ones(4800, np.float32), 24000)
    await e.on_frame(SILENCE)
    assert [m["src"] for m in of_type(msgs, "spec")] == ["mic", "out"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "words,echo", [("what time is it", False), ("one two three", True)]
)
async def test_talking_over_jarvis_shows_the_microphone_at_once(words, echo):
    e, p, msgs = make(words)
    e.send_spectrum = True
    async with playing(p):
        e.say(3, LONG, "en")
        await until(lambda: e.state == State.SPEAKING)
        e.ears.vad.p = 0.95
        for _ in range(4):
            await e.on_frame(SILENCE)
        assert {"type": "hearing", "on": True} in msgs and not of_type(msgs, "barge")
        msgs.clear()
        await talk_over(e, 1)
        assert {m["src"] for m in of_type(msgs, "spec")} == {"mic"}
        await e.on_frame(SILENCE)
        # only an echo gives the box back to Jarvis
        assert ({"type": "hearing", "on": False} in msgs) == echo
        await e.interrupt()
