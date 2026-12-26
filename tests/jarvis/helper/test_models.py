"""helper_models: model settings, loading and the capability check."""

from __future__ import annotations

import json
import threading
import time
from types import SimpleNamespace

import helper_models
import pytest

from .fake_request import HUD, FakeRequest


def test_settings_from_query_clamps_context():
    assert helper_models.settings_from_query(
        {"reasoning": "1", "thinking": "0", "context": "99999999"}
    ) == {
        "reasoning": True,
        "thinking": False,
        "context": helper_models.CONTEXT_RANGE[1],
    }
    assert helper_models.settings_from_query({"context": "10"}) == {"context": 1024}


def test_settings_are_saved_per_model(tmp_path, monkeypatch):
    monkeypatch.setattr(helper_models, "SETTINGS_PATH", tmp_path / "s.json")
    helper_models.save_model_settings("gemma", {"context": 65536})
    assert helper_models.model_settings("gemma") == {
        "reasoning": False,
        "thinking": False,
        "context": 65536,
    }
    assert helper_models.model_settings("other") == helper_models.SET_DEFAULTS


def test_switch_matters():
    assert helper_models.switch_matters((10, False), (10, True))
    assert helper_models.switch_matters((10, False), (40, False))
    assert not helper_models.switch_matters((10, False), (12, False))


def test_only_one_model_load_at_a_time(monkeypatch, tmp_path):
    monkeypatch.setattr(helper_models, "SETTINGS_PATH", tmp_path / "s.json")
    started, release, done = [], threading.Event(), threading.Event()

    def slow_load(mid, ctx):
        started.append(mid)
        release.wait(5)
        helper_models.work.loading = None
        done.set()

    monkeypatch.setattr(helper_models, "_do_load", slow_load)
    results = []
    threads = [
        threading.Thread(
            target=lambda: results.append(helper_models.start_load("gemma"))
        )
        for _ in range(5)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    release.set()
    assert done.wait(5)  # the shared state is reset for the next test
    assert started == ["gemma"]
    assert sum(1 for r in results if r.get("error") == "busy") == 4


@pytest.fixture
def one_model(monkeypatch, tmp_path):
    monkeypatch.setattr(helper_models, "SETTINGS_PATH", tmp_path / "s.json")
    monkeypatch.setattr(helper_models, "list_models", lambda: [{"id": "gemma"}])


def ask(path, origin=HUD):
    h = FakeRequest(path, origin=origin)
    helper_models.serve_model_api(h)
    return h


def test_model_api_changes_only_known_models(one_model):
    assert ask("/m/set?model=gemma&context=4096").json()["context"] == 4096
    assert ask("/m/set?model=evil&context=1").json() == {"error": "unknown model"}
    assert ask("/m/format").json() == {"error": "unknown"}
    assert helper_models.all_model_settings().keys() == {"gemma"}


def test_model_changes_only_from_the_hud(one_model):
    assert ask("/m/set?model=gemma&context=4096", origin=None).code == 403
    assert helper_models.all_model_settings() == {}
    assert ask("/m/list", origin=None).json()["models"] == [{"id": "gemma"}]


def test_model_api_answers_with_a_short_error(one_model, monkeypatch):
    assert "invalid literal" in ask("/m/set?model=gemma&context=x").json()["error"]

    def off():
        raise OSError("LM Studio is off")

    monkeypatch.setattr(helper_models, "list_models", off)
    assert ask("/m/list").json() == {"error": "LM Studio is off"}


@pytest.mark.parametrize("damaged", ["{half", "[]"])
def test_damaged_settings_are_not_overwritten(one_model, tmp_path, damaged):
    settings = tmp_path / "s.json"
    settings.write_text(damaged)
    assert "s.json is damaged" in ask("/m/set?model=gemma&context=4096").json()["error"]
    assert settings.read_text() == damaged
    assert helper_models.model_settings("gemma") == helper_models.SET_DEFAULTS


# -------------------------------------------------------------------- LM Studio
@pytest.fixture
def lms(monkeypatch):
    """A fake lms tool: its reply to "ls" and "ps", and the calls it got."""
    fake = SimpleNamespace(models=[], calls=[])

    def run(*args, timeout):
        fake.calls.append(args[0])
        return SimpleNamespace(stdout=json.dumps(fake.models))

    monkeypatch.setattr(helper_models, "_lms", run)
    monkeypatch.setattr(helper_models, "work", helper_models._ModelWork())
    monkeypatch.setattr(helper_models, "_size", helper_models._ModelSize())
    return fake


class LmStudioPage:
    """The answer of LM Studio's model list."""

    def __init__(self, models):
        self.models = models

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return None

    def read(self, *_size):
        return json.dumps({"data": self.models})


def test_list_models_joins_state_size_settings_and_checks(lms, monkeypatch, tmp_path):
    monkeypatch.setattr(helper_models, "SETTINGS_PATH", tmp_path / "s.json")
    monkeypatch.setattr(helper_models, "CAPS_PATH", tmp_path / "c.json")
    helper_models.save_model_settings("gemma", {"thinking": True})
    checks = {"gemma": {"reasoning": True, "thinking": False, "detail": {}}}
    (tmp_path / "c.json").write_text(json.dumps(checks))
    lms.models = [{"modelKey": "gemma", "sizeBytes": 17_040_000_000}, {}]
    known = [
        {
            "id": "gemma",
            "type": "vlm",
            "state": "loaded",
            "max_context_length": 131072,
            "loaded_context_length": 8192,
        },
        {"id": "nomic", "type": "embeddings"},
    ]
    page = LmStudioPage(known)
    monkeypatch.setattr(
        helper_models.urllib.request, "urlopen", lambda url, timeout: page
    )
    assert helper_models.list_models() == [
        {
            "id": "gemma",
            "state": "loaded",
            "max": 131072,
            "size_gb": 17.0,
            "loaded_ctx": 8192,
            "reasoning": False,
            "thinking": True,
            "context": 8192,
            "caps": {"reasoning": True, "thinking": False},
            "probing": False,
        }
    ]


def test_size_of_the_loaded_model_is_asked_once(lms):
    lms.models = [{"identifier": "my-gemma", "sizeBytes": 9_000_000_000}]
    assert helper_models.model_size_gb("my-gemma") == 9.0
    assert helper_models.model_size_gb("my-gemma") == 9.0
    assert helper_models.model_size_gb("other") is None
    assert helper_models.model_size_gb("other") is None  # not again at once
    assert lms.calls == ["ps", "ps"]
    assert helper_models.model_size_gb(None) is None


def test_loaded_llm_ignores_embedding_models():
    models = [
        {"id": "nomic", "state": "loaded", "type": "embeddings"},
        {"id": "gemma", "state": "loaded", "type": "llm"},
    ]
    assert helper_models.loaded_llm(models) == "gemma"
    assert helper_models.loaded_llm([]) is None


# -------------------------------------------------------------- capability check
@pytest.fixture
def loaded(monkeypatch, tmp_path):
    """ "gemma" is loaded; its answers get longer only with the thinking switch."""
    monkeypatch.setattr(helper_models, "CAPS_PATH", tmp_path / "c.json")
    monkeypatch.setattr(helper_models, "work", helper_models._ModelWork())
    live = helper_models.live.__class__({"model": "gemma"})
    monkeypatch.setattr(helper_models, "live", live)
    fake = SimpleNamespace(calls=0, error=None)

    def answer(_model, extra):
        fake.calls += 1
        if fake.error:
            raise fake.error
        thinks = extra.get("chat_template_kwargs", {}).get("enable_thinking", False)
        return (90, True) if thinks else (10, False)

    monkeypatch.setattr(helper_models, "_probe_call", answer)
    return fake


def test_a_new_model_is_checked_once(loaded):
    helper_models.caps_step()
    helper_models.caps_step()
    assert loaded.calls == 4
    checked = helper_models.read_caps()["gemma"]
    assert (checked["reasoning"], checked["thinking"]) == (False, True)


def test_a_failed_check_is_tried_again_later(loaded, monkeypatch):
    loaded.error = OSError("model is busy")
    helper_models.caps_step()
    helper_models.caps_step()
    assert loaded.calls == 1 and helper_models.read_caps() == {}
    loaded.error = None
    later = time.time() + helper_models.PROBE_RETRY_AFTER + 1
    monkeypatch.setattr(helper_models.time, "time", lambda: later)
    helper_models.caps_step()
    assert "gemma" in helper_models.read_caps()


def test_a_check_keeps_the_results_of_other_models(loaded, tmp_path):
    (tmp_path / "c.json").write_text('{"qwen": {"reasoning": true, "thinking": true}}')
    helper_models.caps_step()
    assert helper_models.read_caps().keys() == {"qwen", "gemma"}


def test_a_damaged_check_file_is_replaced(loaded, tmp_path):
    (tmp_path / "c.json").write_text("{half")
    helper_models.caps_step()
    assert helper_models.read_caps().keys() == {"gemma"}
