"""Live voice only: the server's own Whisper stays out of GPU memory until used."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from openjarvis.server.api_routes import speech_router
from openjarvis.speech import _discovery


class FakeWhisper:
    backend_id = "faster-whisper"

    def __init__(self):
        self._model = None

    def health(self):
        self._model = object()
        return True


@pytest.mark.parametrize("tts, loaded", [("none", False), ("chatterbox", True)])
def test_loaded_at_start_only_without_live_voice(monkeypatch, tts, loaded):
    cfg = SimpleNamespace(
        speech=SimpleNamespace(backend="faster-whisper", tts_backend=tts)
    )
    monkeypatch.setattr(_discovery, "_create_backend", lambda k, c: FakeWhisper())
    backend = _discovery.get_speech_backend(cfg)
    assert (backend._model is not None) is loaded

    app = FastAPI()
    app.include_router(speech_router)
    app.state.speech_backend, app.state.config = backend, cfg
    r = TestClient(app).get("/v1/speech/health").json()
    assert r["available"] is True and (backend._model is not None) is loaded
