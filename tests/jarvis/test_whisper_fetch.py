"""tools/whisper_fetch.py: which model is downloaded, and that it never fails."""

from __future__ import annotations

import sys
from types import SimpleNamespace

import pytest
import whisper_fetch


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(whisper_fetch, "JARVIS_DIR", tmp_path)
    return tmp_path


@pytest.fixture
def downloads(monkeypatch):
    """The repositories asked for; the fake download creates model.bin."""
    asked = []

    def snapshot_download(repo, local_dir, allow_patterns):
        asked.append(repo)
        with open(f"{local_dir}/model.bin", "wb") as f:
            f.write(b"x")

    fake = SimpleNamespace(snapshot_download=snapshot_download)
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake)
    return asked


@pytest.mark.parametrize(
    "config, size",
    [
        ('[speech]\nmodel = "small"', "small"),
        ('[speech]\nbackend = "none"\nmodel = "small"', ""),
        ("[other]", ""),
        (None, ""),
    ],
)
def test_configured_size(home, config, size):
    if config is not None:
        (home / "config.toml").write_text(config, encoding="utf-8-sig")
    assert whisper_fetch.configured_size() == size


def test_a_damaged_config_is_reported(home, capsys):
    (home / "config.toml").write_text("[speech", encoding="utf-8")
    assert whisper_fetch.configured_size() == ""
    assert "Cannot read" in capsys.readouterr().out


def test_model_is_downloaded_once(home, downloads, capsys):
    whisper_fetch.main(["whisper_fetch.py", "base"])
    whisper_fetch.main(["whisper_fetch.py", "base"])
    assert downloads == ["Systran/faster-whisper-base"]
    assert capsys.readouterr().out.count("Speech model ready.") == 1


def test_unknown_sizes_are_ignored(home, downloads):
    whisper_fetch.main(["whisper_fetch.py", "../evil"])
    assert downloads == []


def test_a_failed_download_does_not_fail_the_caller(home, monkeypatch, capsys):
    def offline(*_args, **_kwargs):
        raise OSError("offline")

    fake = SimpleNamespace(snapshot_download=offline)
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake)
    whisper_fetch.main(["whisper_fetch.py", "base"])
    assert "download failed (offline)" in capsys.readouterr().out
