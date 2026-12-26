"""The terminal program: arguments, keyboard mode, loading order."""

import asyncio
import io

import pytest
from fakes import CFG, DrainPlayer, FakeLLM, FakeTTS, ears, playing, until
from jarvis_voice import config, loading, main
from jarvis_voice.chat import ChatEngine
from jarvis_voice.engine import State


def test_command_line():
    args = main.parse_args(["--type", "--sapi", "--config", "x.toml"])
    assert args.type and args.sapi and args.config == "x.toml"
    assert not args.list_devices


def test_shipped_config_has_every_section():
    cfg = config.load()
    assert cfg["voices"][cfg["tts"]["start_voice"]]["kind"] == "design"
    assert {"stt", "vad", "audio", "llm"} <= cfg.keys()


@pytest.mark.asyncio
async def test_typing_while_he_talks_interrupts():
    p = DrainPlayer()
    llm = FakeLLM("One is here. Two is here. Three is here.")
    e = ChatEngine(CFG, p, FakeTTS(), ears(), llm, log=lambda *a: None)
    async with playing(p):
        await main.answer_line(e, "  \n")
        assert e.task is None
        await main.answer_line(e, "first\n")
        await until(lambda: e.state == State.SPEAKING)
        await main.answer_line(e, "second\n")
        await e.task
    asked = [m["content"] for m in e.history if m["role"] == "user"]
    assert asked == ["first", "second"]
    assert e.history[2]["content"].endswith("[interrupted by user]")


@pytest.mark.asyncio
async def test_keyboard_lines_arrive(monkeypatch):
    monkeypatch.setattr(main.sys, "stdin", io.StringIO("a\nb\n"))
    lines = main.read_keyboard()
    got = [await asyncio.wait_for(lines.get(), 5) for _ in range(2)]
    assert got == ["a\n", "b\n"]


@pytest.mark.asyncio
async def test_keyboard_mode_loads_no_ears(monkeypatch):
    class Studio(FakeLLM):
        async def resolve_model(self):
            return "m"

    def not_here(*a):
        raise AssertionError("not needed without a microphone")

    monkeypatch.setattr(main, "LMStudio", lambda cfg: Studio("Fine."))
    monkeypatch.setattr(loading, "make_tts", lambda cfg, voices: FakeTTS())
    monkeypatch.setattr(main, "Player", lambda device: DrainPlayer())
    for name in ("Whisper", "Silero", "load_aec"):
        monkeypatch.setattr(main, name, not_here)
    engine = await main.load_engine(config.load(), None)
    async with playing(engine.player):
        await engine.start_turn(text="How are you?")
    assert engine.history[-1]["content"] == "Fine."


def test_he_works_without_echo_cancelling(monkeypatch):
    lines = []

    def missing(*a):
        raise ImportError("no livekit")

    monkeypatch.setattr(loading, "Aec", missing)
    assert loading.load_aec({}, lines.append) is None
    assert "no livekit" in lines[0]
    monkeypatch.setattr(loading, "Aec", lambda delay, noise: (delay, noise))
    assert loading.load_aec({"aec": {"delay_ms": 80}}, lines.append) == (80, True)
    assert loading.load_aec({"aec": {"enabled": False}}, lines.append) is None
