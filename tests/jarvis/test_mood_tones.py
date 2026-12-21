"""Mood rules in SOUL.md: read, write, keep the rest of the file."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from openjarvis.core.config import JarvisConfig
from openjarvis.prompt.builder import SystemPromptBuilder
from openjarvis.prompt.mood_tones import (
    DEFAULT_TONES,
    HEADING,
    parse_tones,
    strip_mood_tag,
    with_tones,
)
from openjarvis.server.api_routes import speech_router

SOUL = "# Agent Persona\n\nYou are Jarvis.\n"


def test_section_is_added_once_with_all_nine_moods():
    a = with_tones(SOUL, {})
    assert a.startswith(SOUL.rstrip())
    assert len(DEFAULT_TONES) == 9 and parse_tones(a) == DEFAULT_TONES
    assert with_tones(a, {}) == a


def test_only_the_named_tone_changes():
    a = with_tones(SOUL + "\nOwn text.\n", {})
    b = with_tones(a, {"sad": "like\na friend \\1"})
    assert parse_tones(b) == {**DEFAULT_TONES, "sad": "like a friend \\1"}
    assert b.replace("like a friend \\1", DEFAULT_TONES["sad"]) == a


def test_deleted_line_comes_back_and_later_sections_stay():
    a = with_tones(SOUL, {}) + "\n## Mine\n\nKeep this.\n"
    a = a.replace(f"- happy: match tone: {DEFAULT_TONES['happy']}\n", "")
    b = with_tones(a, {"happy": "party"})
    assert parse_tones(b)["happy"] == "party" and b.count(HEADING) == 1
    assert b.index("- happy") < b.index("## Mine") and b.endswith("Keep this.\n")


def test_tag_is_cut_for_memory():
    assert strip_mood_tag("[mood: sad] Call mum") == "Call mum"
    assert strip_mood_tag("Explain [mood: sad] tags") == "Explain [mood: sad] tags"


@pytest.fixture
def client(tmp_path):
    cfg = JarvisConfig()
    cfg.memory_files.soul_path = str(tmp_path / "SOUL.md")
    cfg.memory_files.memory_path = cfg.memory_files.user_path = ""
    (tmp_path / "SOUL.md").write_text(SOUL, encoding="utf-8")
    app = FastAPI()
    app.include_router(speech_router)
    app.state.config = cfg
    app.state.agent = type("A", (), {})()
    app.state.agent._prompt_builder = SystemPromptBuilder(
        agent_template="", memory_files_config=cfg.memory_files
    )
    return TestClient(app)


def test_saved_tone_reaches_the_running_prompt(client):
    builder = client.app.state.agent._prompt_builder
    assert "match tone" not in builder.build()
    assert client.get("/v1/speech/mood-tones").json()["tones"] == DEFAULT_TONES
    r = client.post("/v1/speech/mood-tones", json={"tones": {"sad": "very soft"}})
    assert r.status_code == 200 and r.json()["tones"]["sad"] == "very soft"
    assert "- sad: match tone: very soft" in builder.build()
    r = client.post("/v1/speech/mood-tones", json={"tones": None})
    assert r.json()["tones"] == DEFAULT_TONES


def test_bad_requests_change_nothing(client):
    post = client.post
    assert post("/v1/speech/mood-tones", json={"tones": {"x": "y"}}).status_code == 400
    assert post("/v1/speech/mood-tones", json=[1]).status_code == 400
    r = post(
        "/v1/speech/mood-tones",
        content='{"tones": {"sad": "evil"}}',
        headers={"content-type": "text/plain"},
    )
    assert r.status_code == 415
    assert "match tone" not in client.app.state.agent._prompt_builder.build()
