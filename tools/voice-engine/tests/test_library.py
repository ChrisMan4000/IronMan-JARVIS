"""Voices of the HUD: names, clips, uploads."""

import json

import numpy as np
import pytest
import soundfile as sf
from fakes import sound
from jarvis_voice import config, voice_library
from jarvis_voice.voice_library import (
    ClipError,
    all_voices,
    clip_opening,
    edit_clip,
    remember_ref_text,
    save_clip,
)


def test_edit_clip_rename_delete_and_guards(tmp_path, home):
    w = tmp_path / "bob.wav"
    w.write_bytes(b"RIFF")
    far = str(tmp_path.parent / "far.wav")
    vs = {
        "clip_bob": {"kind": "clone", "ref_audio": str(w), "label": "BOB"},
        "jarvis": {"kind": "design", "label": "JARVIS"},
        "clip_far": {"kind": "clone", "ref_audio": far, "label": "FAR"},
    }

    def edit(vid, action, label="", current=None):
        return edit_clip(vs, vid, action, label, current, home=tmp_path)["ok"]

    assert not edit("jarvis", "delete") and not edit("nobody", "delete")
    assert not edit("clip_far", "delete")  # outside the voices folder
    assert not edit("clip_bob", "rename", "<>")
    assert edit("clip_bob", "rename", "Uncle Bob")
    assert vs["clip_bob"]["label"] == "UNCLE BOB"
    assert json.loads((tmp_path / "bob.json").read_text("utf-8")) == {
        "label": "Uncle Bob"
    }
    assert not edit("clip_bob", "delete", current="clip_bob")
    remember_ref_text(vs["clip_bob"], "good evening")
    assert edit("clip_bob", "delete", current="jarvis")
    assert json.loads(voice_library.REFS.read_text("utf-8")) == {}
    voice_library.REFS.unlink()
    assert "clip_bob" not in vs and not list(tmp_path.iterdir())


def test_upload_becomes_a_short_mono_clip(home):
    vid, voice = save_clip(sound(25), "../my voice!.wav")
    assert vid == "clip_my_voice" and voice["label"] == "MY_VOICE"
    data, sr = sf.read(home / "my_voice.wav")
    assert data.ndim == 1 and len(data) == 20 * sr
    assert abs(np.abs(data).max() - 0.9) < 0.01
    assert save_clip(sound(4), "my voice.wav")[0] == "clip_my_voice_2"


@pytest.mark.parametrize(
    "data, reason", [(b"no sound", "cannot read"), (sound(1), "too short")]
)
def test_bad_upload_says_why_and_leaves_nothing(home, data, reason):
    with pytest.raises(ClipError, match=reason):
        save_clip(data, "x.wav")
    assert not home.exists()


def test_all_voices_survives_damaged_files(home):
    save_clip(sound(4), "bob.wav")
    (home / "bob.json").write_text('{"label": ', "utf-8")
    voice_library.REFS.write_text("{", "utf-8")
    cfg = {"voices": config.load()["voices"]}
    voices = all_voices(cfg)
    assert voices["clip_bob"]["label"] == "BOB"
    assert voices["jarvis"]["desc"] == "Designed voice"
    assert "mine" not in voices  # no recording yet
    assert "qwen_ryan" not in voices  # config.toml has its own Ryan
    assert voices["qwen_uncle_fu"]["label"] == "UNCLE FU"


def test_words_of_a_clip_are_kept_for_the_next_start(home):
    _, voice = save_clip(sound(18), "bob.wav")
    assert len(clip_opening(voice)) == 15 * 16000
    remember_ref_text(voice, "good evening")
    voices = all_voices({"voices": {}})
    assert voices["clip_bob"]["ref_text"] == "good evening"
    assert [f.name for f in home.parent.glob("*.tmp")] == []


def test_failed_write_keeps_the_old_file(home, monkeypatch):
    _, voice = save_clip(sound(4), "bob.wav")
    remember_ref_text(voice, "old")

    def disk_full(*a):
        raise OSError("disk full")

    monkeypatch.setattr(voice_library.os, "replace", disk_full)
    with pytest.raises(OSError):
        remember_ref_text(voice, "new")
    assert json.loads(voice_library.REFS.read_text("utf-8")) == {"bob.wav": "old"}


def test_damaged_files_are_not_overwritten(home):
    vid, voice = save_clip(sound(4), "bob.wav")
    label = home / "bob.json"
    label.write_text('{"label": "Bob", "note"', "utf-8")
    renamed = edit_clip({vid: voice}, vid, "rename", "Uncle Bob")
    assert renamed["ok"] is False and "bob.json" in renamed["msg"]
    assert label.read_text("utf-8") == '{"label": "Bob", "note"'
    voice_library.REFS.write_text("{", "utf-8")
    remember_ref_text(voice, "good evening")
    assert voice["ref_text"] == "good evening"  # used now, only not saved
    assert voice_library.REFS.read_text("utf-8") == "{"


def test_a_voice_that_cannot_work_is_left_out_with_a_reason(tmp_path, capsys):
    toml = tmp_path / "config.toml"
    toml.write_text(
        """
[voices.good]
kind = "custom"
speaker = "Ryan"
[voices.typo]
kind = "clown"
[voices.mine]
kind = "clone"
[voices.butler]
kind = "design"
instruct = "dry"
"""
    )
    assert list(config.load(toml)["voices"]) == ["good"]
    said = capsys.readouterr().out
    assert "'typo' left out, kind must be one of: design, custom, clone" in said
    assert "'mine' left out, it needs ref_audio" in said
    assert "'butler' left out, it needs ref_text" in said
