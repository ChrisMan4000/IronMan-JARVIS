"""Logic tests with fake mic/LLM/TTS: no GPU, no LM Studio needed.
Run: .venv\\Scripts\\python.exe -m pytest tests -q"""
import asyncio
import time

import numpy as np
import pytest

from jarvis_voice.audio import Player
from jarvis_voice.chunker import Chunker, clean
from jarvis_voice.engine import Engine, State

CFG = {"vad": {"threshold": 0.5, "barge_in_threshold": 0.8, "barge_in_min_ms": 96,
               "end_silence_ms": 96, "min_utterance_ms": 64, "echo_ratio": 0},
       "llm": {"system_prompt": "sys"}}


class FakeLLM:
    def __init__(self, text, delay=0.02):
        self.text, self.delay, self.done_at, self.calls = text, delay, None, 0

    async def stream(self, messages):
        self.calls += 1
        for w in self.text.split(" "):
            await asyncio.sleep(self.delay)
            yield w + " "
        self.done_at = time.perf_counter()


class FakeTTS:
    voices = {"jarvis": {"aliases": ["standard"]}, "mine": {"aliases": ["my voice"]}}
    voice = "jarvis"

    def __init__(self, sec=0.01):
        self.sec = sec

    def set_voice(self, n):
        self.voice = n

    def synth(self, text, lang="en"):
        time.sleep(self.sec)
        return np.full(2400 * max(1, len(text) // 10), 0.1, dtype=np.float32), 24000


class FakeSTT:
    def __init__(self, text):
        self.text = text

    def transcribe(self, audio):
        return self.text, "en"


class FakeVAD:
    def __init__(self):
        self.p = 0.0

    def prob(self, f):
        return self.p


class DrainPlayer(Player):
    """Player without a sound card: a background task pulls audio in real time."""

    def __init__(self):
        super().__init__(real=False)
        self.heard = []

    async def drain(self):
        while True:
            out = self.pull(480)
            if out.any():
                self.heard.append(self.gen)
            await asyncio.sleep(0.02)


def make(llm_text="One. Two is here. Three is here. Four is here. Five is here.", stt="hello"):
    p = DrainPlayer()
    e = Engine(CFG, None, p, FakeVAD(), FakeSTT(stt), FakeLLM(llm_text), FakeTTS(), log=lambda *a: None)
    return e, p


def test_chunker_first_piece_is_short():
    c = Chunker()
    out = []
    for t in "Well, sir, I have analysed the options. My recommendation would be to wait.".split(" "):
        out += c.feed(t + " ")
    out += c.flush()
    assert out[0] == "Well, sir, I have analysed the options."
    assert out[1] == "My recommendation would be to wait."


def test_chunker_strips_markdown():
    c = Chunker()
    assert c.feed("**Hello** there, `sir`. ") == ["Hello there, sir."]


@pytest.mark.parametrize("text, spoken", [
    ("see [the docs](https://a.b/c) now", "see the docs now"),
    ("[[1]](https://a.b) and [2](https://c.d)", "[1] and 2"),
    ("[x](https://a.b/y_(z)) end", "x end"),
    ("a [note] and [y](u)", "a [note] and y"),
    ("[](https://a.b) end", "end"),
])
def test_links_are_spoken_as_their_label(text, spoken):
    assert clean(text) == spoken


@pytest.mark.parametrize("part", ["[", "[a", "[](", "](", "[]()", "[[a]", "[](()", "[a](b", "(" , "[a]("])
def test_crafted_brackets_stay_fast(part):
    t0 = time.perf_counter()
    clean(part * 50_000)
    clean("[](" + part * 50_000)
    assert time.perf_counter() - t0 < 2


@pytest.mark.asyncio
async def test_speaks_before_llm_finished():
    e, p = make()
    d = asyncio.create_task(p.drain())
    await e.start_turn(text="hi")
    st = e.stats[-1]
    first_audio_abs = st["t0"] + st["first_audio_ms"] / 1000
    assert first_audio_abs < e.llm.done_at, "audio must start before the LLM is done"
    assert e.history[-1]["role"] == "assistant" and "Five" in e.history[-1]["content"]
    d.cancel()


@pytest.mark.asyncio
async def test_barge_in_stops_fast_and_no_stale_audio():
    e, p = make()
    d = asyncio.create_task(p.drain())
    e.start_turn(text="tell me a lot")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    old = e.gen
    await e.interrupt()
    assert e.last_stop_ms < 150
    assert not p.q and not p.busy() or p.gen != old
    n = len(p.heard)
    await asyncio.sleep(0.4)                       # old TTS/LLM must not come back
    assert all(g != old for g in p.heard[n:]), "stale audio played after interrupt"
    assert e.history[-1]["content"].endswith("[interrupted by user]")
    d.cancel()


@pytest.mark.asyncio
async def test_voice_activity_interrupts_then_recovers():
    e, p = make()
    d = asyncio.create_task(p.drain())
    e.start_turn(text="first question")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    frame = np.zeros(512, dtype=np.float32)
    e.vad.p = 0.95                                  # user talks over JARVIS
    for _ in range(4):
        await e.on_frame(frame)
    assert p.paused                                 # paused at once, checking
    e.vad.p = 0.0
    e.stt.text = "wait, that's not what I meant"
    for _ in range(4):
        await e.on_frame(frame)                     # pause -> check -> new turn
    await e.check_task
    assert e.last_stop_ms < 150
    await e.task
    roles = [m["role"] for m in e.history]
    assert roles == ["system", "user", "assistant", "user", "assistant"]
    assert e.history[2]["content"].endswith("[interrupted by user]")
    assert e.history[3]["content"] == "wait, that's not what I meant"
    assert e.state == State.LISTENING
    d.cancel()


@pytest.mark.asyncio
async def test_own_echo_is_ignored_and_resumes():
    e, p = make()
    d = asyncio.create_task(p.drain())
    e.start_turn(text="question")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    frame = np.zeros(512, dtype=np.float32)
    e.vad.p = 0.95
    for _ in range(4):
        await e.on_frame(frame)
    e.vad.p = 0.0
    e.stt.text = "One. Two is"                      # his own words came back through the mic
    for _ in range(4):
        await e.on_frame(frame)
    await e.check_task
    assert not p.paused
    await e.task
    assert e.history[-1]["content"].endswith("Five is here.")
    d.cancel()


@pytest.mark.asyncio
async def test_quiet_echo_does_not_interrupt():
    e, p = make()
    e.echo_ratio = 1.5
    d = asyncio.create_task(p.drain())
    e.start_turn(text="hi")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    e.ratios.extend([1.0] * 50)
    p.recent_level = lambda window=0.8: 0.1
    e.vad.p = 0.95
    for _ in range(5):
        await e.on_frame(np.full(512, 0.05, dtype=np.float32))   # quieter than output = echo
    assert e.state == State.SPEAKING
    e.task.cancel()
    d.cancel()


@pytest.mark.asyncio
async def test_voice_command_switches():
    e, p = make()
    d = asyncio.create_task(p.drain())
    await e.start_turn(text="JARVIS, use my voice")
    assert e.tts.voice == "mine" and e.llm.calls == 0
    d.cancel()


class StreamTTS(FakeTTS):
    def __init__(self):
        super().__init__()
        self.chunks_made = 0

    def stream(self, text, lang="en"):
        for _ in range(20):
            time.sleep(0.02)
            self.chunks_made += 1
            yield np.full(2400, 0.1, dtype=np.float32), 24000


@pytest.mark.asyncio
async def test_streaming_tts_really_stops_generating():
    e, p = make()
    e.tts = StreamTTS()
    d = asyncio.create_task(p.drain())
    e.start_turn(text="long")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    await e.interrupt()
    made = e.tts.chunks_made
    await asyncio.sleep(0.3)
    assert e.tts.chunks_made - made <= 1, "TTS kept generating after interrupt"
    d.cancel()


@pytest.mark.asyncio
async def test_loud_user_beats_learned_echo_once():
    e, p = make()
    e.echo_ratio = 2.0
    e.ratios.extend([0.1] * 50)                     # room echo = 10 % of output
    p.recent_level = lambda window=0.8: 0.3          # echo at mic ~0.03
    d = asyncio.create_task(p.drain())
    e.start_turn(text="hi")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    e.vad.p = 0.95
    calls = []
    orig = e.interrupt

    async def spy():
        calls.append(1)
        await orig()
    e.interrupt = spy
    for _ in range(4):
        await e.on_frame(np.full(512, 0.03, dtype=np.float32))   # echo level: ignored
    assert e.state == State.SPEAKING
    for _ in range(8):
        await e.on_frame(np.full(512, 0.2, dtype=np.float32))    # user talks loud: pause once
    assert p.paused and len(calls) == 0
    d.cancel()


@pytest.mark.asyncio
async def test_thanks_stops_without_answer():
    e, p = make()
    d = asyncio.create_task(p.drain())
    e.start_turn(text="tell me a lot")
    while e.state != State.SPEAKING:
        await asyncio.sleep(0.005)
    calls = e.llm.calls
    await e.interrupt()
    await e.start_turn(text="Thanks!")
    assert e.llm.calls == calls and e.state == State.LISTENING and not p.q
    d.cancel()


def test_cushion_then_one_refill_instead_of_stutter():
    from jarvis_voice.audio import CUSHION_S, OUT_SR
    p = Player(real=False)
    p.stop(1)
    half = np.full(int(OUT_SR * CUSHION_S / 2) + 1, 0.1, np.float32)
    p.play(1, half, OUT_SR)
    assert not p.pull(480).any()                 # too little yet: wait
    p.play(1, half, OUT_SR)
    assert p.pull(480).all()                     # cushion full: talk
    p.pull(len(half) * 2)                        # runs dry in the middle of the answer
    assert p.gaps == 1
    p.play(1, half, OUT_SR)
    assert not p.pull(480).any()                 # refill first
    p.finish(1)
    assert p.pull(480).all()                     # answer complete: play the rest at once
    p.pull(len(half))
    assert p.gaps == 1                           # the normal end is not a gap


def test_short_answer_does_not_wait_for_cushion():
    p = Player(real=False)
    p.stop(1)
    p.play(1, np.full(2400, 0.1, np.float32), 24000)
    p.finish(1)
    assert p.pull(480).all()

def test_chunker_keeps_short_forms_together():
    c = Chunker()
    out = c.feed("Das ist z.B. ein langer Test, am 3. Mai, e.g. this one. Next part here. ") + c.flush()
    assert not any(p.endswith(("z.B.", "3.", "e.g.")) for p in out), out


def test_expand_short_forms_en_de():
    from jarvis_voice.speakable import expand
    assert expand("e.g. 20% for $5, etc.", "en") == "for example 20 percent for 5 dollars, et cetera."
    assert expand("z.B. 5 € bzw. 12°C usw.", "de") == "zum Beispiel 5 Euro beziehungsweise 12 Grad Celsius und so weiter."
