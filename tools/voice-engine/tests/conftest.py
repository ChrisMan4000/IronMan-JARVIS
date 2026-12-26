"""Shared fixtures."""

import pytest
from jarvis_voice import voice_library


@pytest.fixture
def home(tmp_path, monkeypatch):
    """An empty voices folder instead of the user's own."""
    folder = tmp_path / "clips"
    monkeypatch.setattr(voice_library, "HOME_VOICES", folder)
    monkeypatch.setattr(voice_library, "REFS", tmp_path / "_refs.json")
    return folder
