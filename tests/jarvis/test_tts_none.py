"""speech.tts_backend = "none" (installer choice: Qwen live voice only) means no server voice and no fallback."""

from openjarvis.speech._tts_discovery import get_tts_backend


def test_none_returns_no_backend_and_tries_nothing():
    seen: set[str] = set()
    assert get_tts_backend("none", attempted=seen) is None
    assert seen == set()   # no other backend was tried (Kokoro would download its model)
