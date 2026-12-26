"""The one place that names the Jarvis data folder."""

from __future__ import annotations

import os

import pytest

from openjarvis.tools import jarvis_home, tado_heating, tool_marks


def test_folder_is_dot_openjarvis_in_home():
    assert jarvis_home.JARVIS_DIR.name == ".openjarvis"
    assert str(jarvis_home.JARVIS_DIR.parent) == os.path.expanduser("~")


def test_path_joins_below_the_folder():
    clip = jarvis_home.path("voices", "a.wav")
    assert clip == jarvis_home.JARVIS_DIR / "voices" / "a.wav"


def test_a_failed_write_keeps_the_old_file(tmp_path, monkeypatch):
    file = tmp_path / "new folder" / "data.txt"
    jarvis_home.write_text_atomic(file, "old")

    def disk_full(*_args):
        raise OSError("disk full")

    monkeypatch.setattr(jarvis_home.os, "replace", disk_full)
    with pytest.raises(OSError):
        jarvis_home.write_text_atomic(file, "new")
    assert file.read_text(encoding="utf-8") == "old"


def test_tools_use_the_shared_folder():
    assert tado_heating.TOKEN_FILE == jarvis_home.path("tado-token.json")
    assert tool_marks.WEB_LINKS_FILE == jarvis_home.path("tool-web_search-links.txt")
