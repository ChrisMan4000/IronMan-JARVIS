"""Chatterbox voice backend: loads without torch, speaks, streams, recovers."""

from __future__ import annotations

import importlib
import io
import json
import logging
import os
import subprocess
import sys

import numpy as np
import pytest

from openjarvis.speech import chatterbox_clips as clips
from openjarvis.speech import chatterbox_model, voice_log
from openjarvis.speech import chatterbox_tts as ct
from openjarvis.speech.chatterbox_audio import (
    ChunkJoiner,
    change_pace,
    trim_tail,
)

from .chatterbox_fakes import FakeChatterbox, token_sound

sf = pytest.importorskip("soundfile")

TEXT = "x" * 36  # about 2 s of speech


@pytest.fixture(autouse=True)
def own_home(tmp_path, monkeypatch):
    """No test reads the real settings and voices or writes the real voice.log."""
    monkeypatch.setattr(voice_log, "VOICE_LOG", tmp_path / "logs" / "voice.log")
    monkeypatch.setattr(ct, "HUD_SETTINGS", tmp_path / "hud-settings.json")
    monkeypatch.setattr(clips, "VOICES_DIR", tmp_path / "voices")
    (tmp_path / "voices").mkdir()
    before = {n: list(logging.getLogger(n).handlers) for n in voice_log.LOGGED_MODULES}
    yield tmp_path
    for name, handlers in before.items():
        module_logger = logging.getLogger(name)
        for handler in set(module_logger.handlers) - set(handlers):
            module_logger.removeHandler(handler)
            handler.close()


@pytest.fixture
def fake(monkeypatch):
    fake = FakeChatterbox()
    fake.tokens = [(7 * i) % 50 for i in range(90)]  # 3.6 s of speech
    fake.install(monkeypatch)
    return fake


def _choose(home, **settings):
    (home / "hud-settings.json").write_text(json.dumps(settings), encoding="utf-8")


def _add_voice(home, name, **settings):
    clip = home / "voices" / name
    clip.write_bytes(b"sound")
    if settings:
        clip.with_suffix(".json").write_text(json.dumps(settings), encoding="utf-8")
    return str(clip)


def _pcm(data):
    return np.frombuffer(data, np.int16)


# ---------- installing ----------


def test_modules_load_without_torch_or_chatterbox(monkeypatch):
    for name in ("torch", "torchaudio", "chatterbox"):
        monkeypatch.setitem(sys.modules, name, None)  # importing them now fails
    for name in ("chatterbox_tts", "chatterbox_model"):
        monkeypatch.delitem(sys.modules, f"openjarvis.speech.{name}")
    module = importlib.import_module("openjarvis.speech.chatterbox_tts")
    assert module.ChatterboxTTSBackend.backend_id == "chatterbox"


def test_health_follows_the_install(monkeypatch):
    monkeypatch.setattr(ct.importlib.util, "find_spec", lambda name: None)
    assert ct.ChatterboxTTSBackend().health() is False
    monkeypatch.setattr(ct.importlib.util, "find_spec", lambda name: object())
    assert ct.ChatterboxTTSBackend().health() is True


# ---------- voice.log ----------


def test_the_log_file_starts_with_the_first_backend(own_home, monkeypatch):
    home_logs = own_home / "logs"
    assert not home_logs.exists()  # importing the module made nothing
    ct.ChatterboxTTSBackend()
    ct.ChatterboxTTSBackend()
    logging.getLogger("openjarvis.server.api_routes").error("route failed")
    logging.getLogger("openjarvis.speech.chatterbox_model").error("model failed")
    lines = (home_logs / "voice.log").read_text(encoding="utf-8").splitlines()
    assert [line.split(": ")[1] for line in lines] == ["route failed", "model failed"]


def test_importing_writes_nothing_into_the_home_folder(tmp_path):
    home = tmp_path / "fresh"
    home.mkdir()
    env = {**os.environ, "HOME": str(home), "USERPROFILE": str(home)}
    code = "import openjarvis.speech.chatterbox_tts"
    subprocess.run([sys.executable, "-c", code], env=env, check=True)
    assert not (home / ".openjarvis" / "logs").exists()


def test_a_blocked_log_folder_does_not_stop_the_voice(own_home, caplog):
    (own_home / "logs").write_text("a file, not a folder")
    ct.ChatterboxTTSBackend()
    assert "cannot write" in caplog.text


def test_an_ignored_model_path_is_reported(caplog):
    ct.ChatterboxTTSBackend(model_path="C:/models/mine")
    assert "model_path is ignored" in caplog.text


# ---------- whole sentences ----------


def test_synthesize_uses_the_clip_and_the_chosen_settings(own_home, fake):
    clip = _add_voice(own_home, "myvoice.WAV")
    result = ct.ChatterboxTTSBackend().synthesize("Hello sir", voice_id=clip)
    calls = {call[0]: call for call in fake.calls}
    assert calls["prepare_conditionals"][1] == (clip,)
    assert calls["generate"] == (
        "generate",
        ("Hello sir", ("voice", clip, 1.0)),
        {
            "language_id": "en",
            "audio_prompt_path": None,  # prepared before, not again per sentence
            "exaggeration": 1.0,
            "cfg_weight": 0.5,
            "temperature": 0.6,
        },
    )
    audio, rate = sf.read(io.BytesIO(result.audio))
    assert rate == 24000 and len(audio) == 2400
    assert result.duration_seconds == pytest.approx(0.1)
    assert result.metadata == {"backend": "chatterbox", "lang_id": "en", "t3": "v3"}


def test_a_clip_is_prepared_again_only_when_it_changed(own_home, fake):
    clip = _add_voice(own_home, "a.wav")
    backend = ct.ChatterboxTTSBackend()
    backend.synthesize("One", voice_id=clip)
    backend.synthesize("Two", voice_id=clip)
    assert fake.names().count("prepare_conditionals") == 1
    os.utime(clip, (1, 1))
    backend.synthesize("Three", voice_id=clip)
    assert fake.names().count("prepare_conditionals") == 2


def test_request_values_win_over_hud_settings_and_are_limited(own_home, fake):
    _choose(own_home, exaggeration=0.7, temperature=0.9, tts_language="de")
    backend = ct.ChatterboxTTSBackend()
    backend.synthesize("One")
    backend.synthesize("Two", exaggeration=9, temperature=0, language_id="xx")
    generated = [call[2] for call in fake.calls if call[0] == "generate"]
    chosen = [
        (g["exaggeration"], g["temperature"], g["language_id"]) for g in generated
    ]
    # Chatterbox does not speak "xx": English
    assert chosen == [(0.7, 0.9, "de"), (2.0, 0.05, "en")]


def test_marks_only_are_never_sent_to_the_model(fake):
    backend = ct.ChatterboxTTSBackend()
    result = backend.synthesize("~~ ")  # a leftover prediction mark: nothing to say
    assert result.duration_seconds == pytest.approx(0.1)
    assert [len(chunk) for chunk in backend.stream("~~ ")] == [2400 * 2]
    assert fake.calls == []


# ---------- models ----------


def test_only_one_model_stays_in_graphics_memory(own_home, fake):
    fake.gpu = True
    backend = ct.ChatterboxTTSBackend()
    for model in ("v3", "v3", "turbo", "v2"):
        _choose(own_home, tts_model=model)
        backend.synthesize("Hello")
    loads = [c for c in fake.calls if c[0] in ("from_pretrained", "empty_cache")]
    assert loads == [
        ("from_pretrained", ("mtl",), {"device": "cuda"}),
        ("empty_cache", (), {}),
        ("from_pretrained", ("turbo",), {"device": "cuda"}),
        ("empty_cache", (), {}),
        ("from_pretrained", ("mtl",), {"device": "cuda"}),
    ]
    assert fake.names().count("load_state_dict") == 1  # V3; V2 comes with the model


def test_weights_that_do_not_load_keep_the_old_ones(fake, caplog):
    fake.fail["weights"] = [True]
    result = ct.ChatterboxTTSBackend().synthesize("Hello")
    assert result.metadata["t3"] == "v2"
    assert "could not load v3, keeping v2" in caplog.text


def test_turbo_speaks_english_with_its_own_model(own_home, fake):
    _choose(own_home, tts_model="turbo")
    clip = _add_voice(own_home, "a.wav")
    backend = ct.ChatterboxTTSBackend()
    result = backend.synthesize("Hallo", voice_id=clip, language_id="de")
    assert result.metadata == {"backend": "chatterbox", "lang_id": "en", "t3": ""}
    assert fake.calls[-2:] == [
        (
            "prepare_conditionals",
            (clip,),
            {"exaggeration": 1.0, "norm_loudness": False},
        ),
        ("generate", ("Hallo", ("voice", clip, 1.0)), {"temperature": 0.6}),
    ]
    assert [len(c) for c in backend.stream("Hello", voice_id=clip)] == [2400 * 2]


# ---------- voices ----------


def test_every_offered_voice_can_be_used(own_home, fake):
    _add_voice(own_home, "anna.wav")
    _add_voice(own_home, "ben.FLAC")
    _add_voice(own_home, "anna.mp3")  # same name: the .wav is taken, as in the server
    _add_voice(own_home, "odd.wav.mp3")
    (own_home / "voices" / "folder.wav").mkdir()
    (own_home / "voices" / "notes.txt").write_text("no clip")
    backend = ct.ChatterboxTTSBackend()
    voices = backend.available_voices()
    assert voices == ["default", "anna", "ben"]
    for voice in voices:
        assert backend.synthesize("Hello", voice_id=voice).voice_id == voice
    used = [call[1][1][1] for call in fake.calls if call[0] == "generate"]
    folder = own_home / "voices"
    assert used == ["built-in mtl", str(folder / "anna.wav"), str(folder / "ben.FLAC")]


def test_a_voice_of_another_backend_means_the_built_in_voice():
    assert clips.find_clip("bm_george") is None
    assert clips.find_clip("../secret") is None


def test_only_the_missing_voices_folder_leaves_the_built_in_voice(own_home):
    (own_home / "voices").rmdir()
    assert clips.voice_names() == ["default"]


@pytest.mark.parametrize("settings, effect", [({"fx": "studio"}, True), ({}, False)])
def test_the_studio_effect_follows_the_clip(own_home, fake, settings, effect):
    pytest.importorskip("scipy")
    fake.wav = _speech(0.5)
    clip = _add_voice(own_home, "a.wav", **settings)
    result = ct.ChatterboxTTSBackend().synthesize("Hello", voice_id=clip)
    audio, _rate = sf.read(io.BytesIO(result.audio), dtype="float32")
    assert np.allclose(audio, fake.wav, atol=1e-4) is not effect


def test_a_broken_effect_file_is_no_effect(own_home):
    clip = _add_voice(own_home, "a.wav")
    (own_home / "voices" / "a.json").write_text("[1, 2]")
    assert clips.studio_effect(clip) is None


# ---------- streaming ----------


def test_streamed_pieces_are_the_whole_speech_without_a_gap(fake):
    chunks = list(ct.ChatterboxTTSBackend().stream(TEXT))
    assert [len(c) // 2 for c in chunks] == [14160, 33600, 33600, 5040]
    whole = np.concatenate([token_sound(t) for t in fake.tokens])
    fade = 720
    whole[-fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
    expected = whole * 0.5 * 32767  # the fake watermark halves the sound
    assert np.abs(_pcm(b"".join(chunks)) - expected).max() <= 1


def test_the_stream_decodes_only_a_window_and_samples_like_generate(fake):
    list(ct.ChatterboxTTSBackend().stream(TEXT))
    decoded = [len(c[2]["speech_tokens"][1]) for c in fake.calls if c[0] == "s3gen"]
    assert decoded == [18, 53, 64, 31]  # not 18, 53, 88, 90
    inference = next(c[2] for c in fake.calls if c[0] == "t3.inference")
    text_tokens = inference.pop("text_tokens")[1]
    row = [255, *map(ord, TEXT + "."), 0]
    assert text_tokens == [row, row]
    assert inference == {
        "t3_cond": ("t3cond", "built-in mtl", 1.0),
        "max_new_tokens": 1000,
        "temperature": 0.6,
        "cfg_weight": 0.5,
        "repetition_penalty": 2.0,
        "min_p": 0.05,
        "top_p": 1.0,
    }


def test_a_missing_watermark_does_not_stop_the_stream(fake):
    fake.watermark_works = False
    assert len(list(ct.ChatterboxTTSBackend().stream(TEXT))) == 4


def test_a_runaway_stream_is_stopped(fake):
    fake.tokens = [1] * 900  # 36 s for two letters
    seconds = len(b"".join(ct.ChatterboxTTSBackend().stream("Hi"))) / 2 / 24000
    assert 2 < seconds < 2.5


def test_a_reader_that_leaves_stops_the_model(fake):
    fake.tokens = [1] * 90
    backend = ct.ChatterboxTTSBackend()
    stream = backend.stream(TEXT)
    next(stream)
    stream.close()
    assert fake.models[0].t3.speech_emb.hooks == []
    assert not backend._lock.locked()  # the next request can start


# ---------- failures ----------


def test_stream_retries_once_after_a_failure_before_any_sound(fake):
    fake.fail["t3"] = [10]  # after 10 tokens: too few for the first piece
    chunks = list(ct.ChatterboxTTSBackend().stream(TEXT))
    assert [len(c) // 2 for c in chunks] == [14160, 33600, 33600, 5040]
    assert fake.names().count("from_pretrained") == 2  # the broken model was dropped


@pytest.mark.parametrize("step", ["t3", "s3gen", "load"])
def test_a_stream_that_fails_twice_raises_and_drops_the_model(fake, step):
    fake.fail[step] = [0, 0] if step == "t3" else [True, True]
    backend = ct.ChatterboxTTSBackend()
    with pytest.raises(RuntimeError, match="broke|Failed to initialize"):
        list(backend.stream(TEXT))
    loads = fake.names().count("from_pretrained")
    assert loads == 2
    assert len(list(backend.stream(TEXT))) == 4  # the next request starts clean
    assert fake.names().count("from_pretrained") == 3


def test_a_failure_after_the_first_sound_is_raised_and_never_repeated(fake):
    fake.fail["t3"] = [40]
    backend = ct.ChatterboxTTSBackend()
    got = []
    with pytest.raises(RuntimeError, match="t3 broke"):
        for chunk in backend.stream(TEXT):
            got.append(chunk)
    assert len(b"".join(got)) == 40 * 960 * 2  # all that was made is still heard
    assert fake.names().count("from_pretrained") == 1
    list(backend.stream(TEXT))
    assert fake.names().count("from_pretrained") == 2


def test_synthesize_reloads_once_then_raises_and_drops_the_model(fake):
    backend = ct.ChatterboxTTSBackend()
    fake.fail["generate"] = [True]
    assert backend.synthesize("Hello").audio
    assert fake.names().count("from_pretrained") == 2
    fake.fail["generate"] = [True, True]
    with pytest.raises(RuntimeError, match="generate broke"):
        backend.synthesize("Hello")
    assert fake.names().count("from_pretrained") == 3
    backend.synthesize("Hello")
    assert fake.names().count("from_pretrained") == 4


def test_the_server_logs_a_stream_that_failed_and_stays_up(own_home, fake):
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from openjarvis.server.api_routes import speech_router

    app = fastapi.FastAPI()
    app.include_router(speech_router)
    app.state.tts_backend = ct.ChatterboxTTSBackend()
    app.state.tts_resolved = True
    app.state.config = None
    client = TestClient(app)
    fake.fail["t3"] = [0, 0]
    failed = client.post("/v1/speech/synthesize_stream", json={"text": TEXT})
    assert (failed.status_code, failed.content) == (200, b"")
    log = (own_home / "logs" / "voice.log").read_text(encoding="utf-8")
    assert "Streamed speech failed" in log and "t3 broke" in log
    assert TEXT not in log
    again = client.post("/v1/speech/synthesize_stream", json={"text": TEXT})
    assert len(again.content) == 90 * 960 * 2


# ---------- sound arithmetic ----------


def _speech(seconds, rate=24000, level=0.5):
    """Noise that stands in for speech (loud enough to never count as quiet)."""
    rng = np.random.default_rng(1)
    return (rng.uniform(-1, 1, int(seconds * rate)) * level).astype(np.float32)


def _pause(seconds):
    return np.zeros(int(seconds * 24000), np.float32)


def test_trim_tail_cuts_mumbling_after_the_pause(caplog):
    caplog.set_level(logging.INFO)
    # 5.5 s for a 2 s sentence: runaway mumbling
    wav = np.concatenate([_speech(2.0), _pause(0.5), _speech(3.0, level=0.3)])
    out = trim_tail(wav, TEXT)
    assert len(out) == pytest.approx(2.14 * 24000, abs=480)  # a bit of the pause stays
    assert abs(out[-1]) < 1e-6  # faded out, no click
    assert "mumbling" in caplog.text and TEXT not in caplog.text


@pytest.mark.parametrize(
    "characters, parts",
    [
        # about 4 s: a pause at 1 s is inside the sentence
        (60, [_speech(1.0), _pause(0.5), _speech(3.0)]),
        (60, [_speech(4.0), _pause(0.5)]),  # only silence after the sentence
        # a pause before the last word of a normal-length piece
        (45, [_speech(2.2), _pause(0.4), _speech(0.4)]),
        (2, [_speech(1.0), _pause(3.0)]),  # long, but nothing follows the pause
    ],
)
def test_trim_tail_keeps_every_word(characters, parts):
    wav = np.concatenate(parts)
    assert trim_tail(wav, "x" * characters) is wav


def test_joiner_blends_windows_that_differ():
    joiner = ChunkJoiner()
    assert joiner.add(np.ones(3000, np.float32), last=False) is None  # held back
    first = joiner.add(np.ones(18 * 960, np.float32), last=False)
    second = joiner.add(np.zeros(30 * 960, np.float32), last=True)
    assert first.min() == 1.0
    assert second[0] == pytest.approx(1.0)  # goes on where the first piece ended
    assert np.all(np.diff(second[:240]) < 0) and not second[240:].any()
    assert len(first) + len(second) == 30 * 960


def test_pace_is_limited_and_1_changes_nothing(fake):
    wav = _speech(1.0)
    assert change_pace(wav, 1.0) is wav
    assert change_pace(wav[:1000], 1.3) is not None and fake.calls == []
    change_pace(wav, 5)
    change_pace(wav, 0.1)
    assert [call[2]["rate"] for call in fake.calls] == [1.3, 0.7]


def test_device_choice(fake):
    assert chatterbox_model.pick_device("cpu") == "cpu"
    assert chatterbox_model.pick_device("auto") == "cpu"
    fake.gpu = True
    assert chatterbox_model.pick_device("auto") == "cuda"
