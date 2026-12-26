"""Logic tests with fake mic/LLM/TTS: no GPU, no LM Studio needed.
Run: .venv\\Scripts\\python.exe -m pytest tests -q"""

import asyncio
import time

import numpy as np
import pytest
from fakes import (
    CFG,
    SILENCE,
    DrainPlayer,
    FakeLLM,
    FakeTTS,
    ears,
    playing,
    talk_over,
    until,
)
from jarvis_voice.audio import CUSHION_S, OUT_SR, Player
from jarvis_voice.chat import ChatEngine, system_prompt
from jarvis_voice.chunker import Chunker, clean, split_text
from jarvis_voice.engine import State
from jarvis_voice.speakable import expand


async def voice_thread_idle(e):
    """Wait until everything the voice thread was given is over."""
    await asyncio.wrap_future(e.tts_pool.submit(lambda: None))
    await asyncio.sleep(0)  # what it handed to the event loop arrives


ANSWER = "One. Two is here. Three is here. Four is here. Five is here."


def make(llm_text=ANSWER, stt="hello", tts=None):
    p = DrainPlayer()
    llm = FakeLLM(llm_text)
    voice = tts or FakeTTS()
    return ChatEngine(CFG, p, voice, ears(stt), llm, log=lambda *a: None), p


def test_chunker_first_piece_is_short():
    text = "Well, sir, I have analysed the options. "
    text += "My recommendation would be to wait."
    c = Chunker()
    out = []
    for t in text.split(" "):
        out += c.feed(t + " ")
    out += c.flush()
    assert out[0] == "Well, sir, I have analysed the options."
    assert out[1] == "My recommendation would be to wait."


def test_chunker_strips_markdown():
    c = Chunker()
    assert c.feed("**Hello** there, `sir`. ") == ["Hello there, sir."]


@pytest.mark.parametrize(
    "text, spoken",
    [
        ("see [the docs](https://a.b/c) now", "see the docs now"),
        ("[[1]](https://a.b) and [2](https://c.d)", "[1] and 2"),
        ("[x](https://a.b/y_(z)) end", "x end"),
        ("a [note] and [y](u)", "a [note] and y"),
        ("[](https://a.b) end", "end"),
    ],
)
def test_links_are_spoken_as_their_label(text, spoken):
    assert clean(text) == spoken


@pytest.mark.parametrize(
    "part", ["[", "[a", "[](", "](", "[]()", "[[a]", "[](()", "[a](b", "(", "[a]("]
)
def test_crafted_brackets_stay_fast(part):
    t0 = time.perf_counter()
    clean(part * 50_000)
    clean("[](" + part * 50_000)
    assert time.perf_counter() - t0 < 2


async def speaking(e, text="tell me a lot"):
    e.start_turn(text=text)
    await until(lambda: e.state == State.SPEAKING)


@pytest.mark.asyncio
async def test_speaks_before_llm_finished():
    e, p = make()
    async with playing(p):
        await e.start_turn(text="hi")
    stats = e.stats[-1]
    first_audio = stats.started + stats.first_audio_ms / 1000
    assert first_audio < e.llm.done_at, "audio must start before the LLM is done"
    assert e.history[-1]["role"] == "assistant"
    assert "Five" in e.history[-1]["content"]


@pytest.mark.asyncio
async def test_barge_in_leaves_no_stale_audio():
    e, p = make()
    async with playing(p):
        await speaking(e)
        old = e.gen
        await e.interrupt()
        assert e.task.done() and not p.busy()
        await voice_thread_idle(e)  # its last piece comes after the interrupt
        assert not p.pieces, "stale audio kept after interrupt"
        p.play(old, np.full(4800, 0.1, np.float32), OUT_SR)
        assert not p.pieces, "stale audio accepted after interrupt"
    assert e.history[-1]["content"].endswith("[interrupted by user]")


@pytest.mark.asyncio
async def test_voice_activity_interrupts_then_recovers():
    words = "wait, that's not what I meant"
    e, p = make(stt=words)
    async with playing(p):
        await speaking(e, "first question")
        e.ears.vad.p = 0.95  # user talks over JARVIS
        for _ in range(4):
            await e.on_frame(SILENCE)
        assert p.paused  # paused at once, checking
        await talk_over(e, 0)
        await e.task
    roles = [m["role"] for m in e.history]
    assert roles == ["system", "user", "assistant", "user", "assistant"]
    assert e.history[2]["content"].endswith("[interrupted by user]")
    assert e.history[3]["content"] == words
    assert e.state == State.LISTENING


@pytest.mark.asyncio
async def test_own_echo_is_ignored_and_resumes():
    e, p = make(stt="One. Two is")  # his own words came back through the mic
    async with playing(p):
        await speaking(e, "question")
        await talk_over(e)
        assert not p.paused
        await e.task
    assert e.history[-1]["content"].endswith("Five is here.")


@pytest.mark.asyncio
async def test_failed_check_goes_on_speaking():
    e, p = make()
    e.ears.stt.error = RuntimeError("CUDA")
    async with playing(p):
        await speaking(e, "question")
        await talk_over(e)
        assert not p.paused
        await e.task
    assert e.history[-1]["content"].endswith("Five is here.")


@pytest.mark.asyncio
async def test_failed_transcription_listens_again():
    e, _ = make()
    e.ears.stt.error = RuntimeError("CUDA")
    await e.start_turn(audio=np.zeros(16000, np.float32))
    assert e.state == State.LISTENING and e.llm.calls == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("words", ["Jarvis, stop!", "stop", "okay thanks"])
async def test_stop_word_counts_even_when_he_just_said_it(words):
    e, p = make("Jarvis can stop. Okay, thanks for that. And there is more to say.")
    async with playing(p):
        await speaking(e)
        e.cur_answer = ["jarvis stop okay thanks"]
        e.ears.stt.text = words
        await talk_over(e)
        await e.task
    assert e.llm.calls == 1 and e.state == State.LISTENING and not p.pieces


@pytest.mark.asyncio
async def test_quiet_echo_does_not_interrupt_but_a_loud_user_pauses():
    e, p = make()
    e.echo.ratio = 2.0
    e.echo.samples.extend([0.1] * 50)  # room echo = 10 % of output
    p.recent_level = lambda window=0.8: 0.3  # echo at mic ~0.03
    async with playing(p):
        await speaking(e, "hi")
        e.ears.vad.p = 0.95
        for _ in range(4):
            await e.on_frame(np.full(512, 0.03, np.float32))
        assert e.state == State.SPEAKING and not p.paused
        for _ in range(4):
            await e.on_frame(np.full(512, 0.2, np.float32))
        assert p.paused and not e.task.done()
        await e.interrupt()


@pytest.mark.asyncio
async def test_no_barge_in_before_the_echo_is_learned():
    e, p = make()
    e.echo.ratio = 2.0
    p.recent_level = lambda window=0.8: 0.3
    async with playing(p):
        await speaking(e, "hi")
        e.ears.vad.p = 0.95
        for _ in range(8):
            await e.on_frame(np.full(512, 0.2, np.float32))
        assert not p.paused
        await e.interrupt()


@pytest.mark.asyncio
async def test_voice_command_switches():
    e, p = make()
    async with playing(p):
        await e.start_turn(text="JARVIS, use my voice")
    assert e.tts.voice == "mine" and e.llm.calls == 0
    assert e.tts.spoken[-1][0] == "Voice switched."


@pytest.mark.asyncio
async def test_streaming_tts_really_stops_generating():
    e, p = make(tts=FakeTTS(chunks=50, sec=0.02))
    async with playing(p):
        await speaking(e, "long")
        await e.interrupt()
        made = e.tts.chunks_made
        await voice_thread_idle(e)
    assert e.tts.chunks_made - made <= 1, "TTS kept generating after interrupt"


@pytest.mark.asyncio
async def test_one_failed_sentence_does_not_end_the_answer():
    e, p = make()
    e.tts.bad_word = "Three"
    async with playing(p):
        await e.start_turn(text="hi")
    spoken = " ".join(text for text, _ in e.tts.spoken)
    assert "Two" in spoken and "Five" in spoken and "Three" not in spoken
    assert e.state == State.LISTENING


@pytest.mark.asyncio
async def test_history_is_trimmed_to_whole_turns():
    e, p = make("Fine.")
    e.max_history = 3
    async with playing(p):
        for n in range(4):
            await e.start_turn(text=f"question {n}")
    assert e.history[0]["role"] == "system" and e.history[1]["role"] == "user"
    assert len(e.history) <= 5
    assert {"role": "user", "content": "question 0"} not in e.history


def test_soul_comes_before_the_voice_rules(tmp_path, monkeypatch):
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path)
    assert system_prompt("rules") == "rules"
    (tmp_path / ".openjarvis").mkdir()
    (tmp_path / ".openjarvis" / "SOUL.md").write_text("# Title\nBe dry.\n", "utf-8")
    assert system_prompt("rules") == "Be dry.\n\nrules"


def test_split_text_keeps_every_word():
    assert split_text("Hello there, sir. All fine") == ["Hello there, sir.", "All fine"]


def test_cushion_then_one_refill_instead_of_stutter():
    p = Player(real=False)
    p.stop(1)
    half = np.full(int(OUT_SR * CUSHION_S / 2) + 1, 0.1, np.float32)
    p.play(1, half, OUT_SR)
    assert not p.pull(480)[0].any()  # too little yet: wait
    p.play(1, half, OUT_SR)
    assert p.pull(480)[0].all()  # cushion full: talk
    p.pull(len(half) * 2)  # runs dry in the middle of the answer
    assert p.gaps == 1
    p.play(1, half, OUT_SR)
    assert not p.pull(480)[0].any()  # refill first
    p.finish(1)
    assert p.pull(480)[0].all()  # answer complete: play the rest at once
    p.pull(len(half))
    assert p.gaps == 1  # the normal end is not a gap


def test_short_answer_does_not_wait_for_cushion():
    p = Player(real=False)
    p.stop(1)
    p.play(1, np.full(2400, 0.1, np.float32), 24000)
    p.finish(1)
    samples, has_sound = p.pull(480)
    assert samples.all() and has_sound
    p.pull(2400)
    assert p.pull(480)[1] is False  # nothing left


def test_chunker_keeps_short_forms_together():
    c = Chunker()
    out = (
        c.feed(
            "Das ist z.B. ein langer Test, am 3. Mai, e.g. this one. Next part here. "
        )
        + c.flush()
    )
    assert not any(p.endswith(("z.B.", "3.", "e.g.")) for p in out), out


def test_expand_short_forms_en_de():
    assert (
        expand("e.g. 20% for $5, etc.", "en")
        == "for example 20 percent for 5 dollars, et cetera."
    )
    assert (
        expand("z.B. 5 € bzw. 12°C usw.", "de")
        == "zum Beispiel 5 Euro beziehungsweise 12 Grad Celsius und so weiter."
    )


@pytest.mark.asyncio
async def test_words_checked_after_switching_off_are_dropped():
    e, _p = make(stt="wait, that's not what I meant")
    e.gen = 5
    await e._check_barge(4, SILENCE)  # the check began before "off"
    assert e.gen == 5 and e.task is None
