"""The voice service as the HUD sees it: HTTP routes and sockets, no models."""

import importlib.util
import io
import json
import threading
import time
import wave
from pathlib import Path

import numpy as np
import pytest
from fakes import CFG, DrainPlayer, FakeTTS, ears, sound
from jarvis_voice import hud_server
from jarvis_voice.hud_engine import HudEngine, parse_numbers
from jarvis_voice.voice_service import VoiceService, next_voice
from jarvis_voice.wav import wav_bytes
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

HUD = {"origin": "http://localhost:5173"}
BASE = "http://127.0.0.1"
WS = "ws://127.0.0.1/ws"


async def fake_load(cfg, send, mood):
    engine = HudEngine(cfg, DrainPlayer(), FakeTTS(), ears(), send, mood=mood)
    return engine, engine.tts.voices


async def broken_load(cfg, send, mood):
    raise RuntimeError("no NVIDIA card")


def client(load=fake_load):
    service = VoiceService(CFG, load)
    return service, TestClient(hud_server.create_app(service), base_url=BASE)


def wait_for(condition):
    end = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < end, "timeout"
        time.sleep(0.005)


@pytest.fixture
def ready(monkeypatch):
    monkeypatch.setattr(hud_server, "torch_mb", lambda: 123)
    service, http = client()
    with http:
        wait_for(lambda: service.engine)
        yield service, http


def read_until(ws, match):
    for _ in range(50):
        msg = ws.receive_json()
        if match(msg):
            return msg
    raise AssertionError("message did not come")


# ---------- who may connect ----------
@pytest.mark.parametrize("path", ["/upload", "/voice", "/mood", "/wav"])
@pytest.mark.parametrize("origin", [{}, {"origin": "https://evil.example"}])
def test_only_the_hud_may_post(ready, path, origin):
    refused = ready[1].post(path, headers=origin, content=b"{}")
    assert refused.status_code == 403
    assert refused.json() == {"ok": False, "msg": "refused: not from the HUD"}


@pytest.mark.parametrize("path", ["/ws", "/phone"])
def test_only_the_hud_may_open_a_socket(ready, path):
    other = {"origin": "https://evil.example"}
    with pytest.raises(WebSocketDisconnect) as closed:
        with ready[1].websocket_connect("ws://127.0.0.1" + path, headers=other):
            pass
    assert closed.value.code == 1008


def test_other_sites_cannot_read_the_status(ready):
    http = ready[1]
    assert http.get("/status").status_code == 200
    cors = "access-control-allow-origin"
    assert http.get("/status", headers=HUD).headers[cors] == HUD["origin"]
    evil = {"origin": "https://evil.example"}
    assert cors not in http.get("/status", headers=evil).headers
    assert http.get("/status", headers={"host": "evil.example"}).status_code == 400


def test_the_same_pages_are_trusted_as_by_the_helper():
    path = Path(__file__).resolve().parents[2] / "helper_http.py"
    spec = importlib.util.spec_from_file_location("helper_http", path)
    helper_http = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper_http)
    assert set(hud_server.HUD_ORIGINS) == set(helper_http.ALLOWED_ORIGINS)


@pytest.mark.parametrize("path", ["/ws", "/phone"])
def test_a_broken_message_does_not_end_the_connection(ready, monkeypatch, path):
    monkeypatch.setattr(hud_server, "Silero", lambda: ears().vad)
    with ready[1].websocket_connect("ws://127.0.0.1" + path, headers=HUD) as ws:
        ws.send_text("{half")
        ws.send_text("[1, 2]")
        ws.send_json({"type": "on"})
        read_until(ws, lambda m: m == {"type": "state", "state": "listening"})


# ---------- start ----------
def test_failed_start_is_visible():
    service, http = client(broken_load)
    with http:
        wait_for(lambda: service.status != "loading")
        status = http.get("/status").json()
        assert status["status"] == "error: no NVIDIA card" and status["voice"] is None
        assert http.post("/upload", headers=HUD).json()["ok"] is False
        assert http.post("/wav", headers=HUD, json={}).status_code == 503
        with http.websocket_connect(WS, headers=HUD) as ws:
            assert ws.receive_json()["status"].startswith("error")
            trouble = read_until(ws, lambda m: m["type"] == "voice")
            assert trouble["ok"] is False and "no NVIDIA card" in trouble["msg"]
            ws.send_json({"type": "say", "id": 4, "text": "hi"})  # does not hang
            said = {"type": "said", "id": 4, "interrupted": False}
            assert ws.receive_json() == said
        with pytest.raises(WebSocketDisconnect) as closed:
            with http.websocket_connect("ws://127.0.0.1/phone", headers=HUD):
                pass
        assert closed.value.code == 1013


def test_stopped_microphone_is_visible_and_he_still_speaks(ready):
    service, http = ready
    with http.websocket_connect(WS, headers=HUD) as ws:
        hello = ws.receive_json()
        assert hello["status"] == "ready" and hello["voice"] == "jarvis"
        assert {v["id"] for v in hello["voices"]} == {"jarvis", "mine"}
        put = service.engine.ears.mic.queue.put_nowait
        service.loop.call_soon_threadsafe(put, OSError("unplugged"))
        trouble = read_until(ws, lambda m: m["type"] == "voice")
        assert "unplugged" in trouble["msg"]
        ws.send_json({"type": "stop"})
        read_until(ws, lambda m: m["type"] == "barge")


def test_status(ready):
    assert ready[1].get("/status").json() == {
        "status": "ready",
        "voice": "jarvis",
        "mood": "off",
        "mood_mb": 0,
        "torch_mb": 123,
    }


# ---------- settings ----------
def settings(ws, **changes):
    ws.send_json({"type": "settings", "settings": changes})


def test_settings_reach_the_engine(ready):
    service, http = ready
    engine = service.engine
    with http.websocket_connect(WS, headers=HUD) as ws:
        settings(
            ws,
            volume=50,
            chunk=4,
            temperature=0.5,
            echo=3,
            barge_ms=400,
            stop_words=" Halt, ,Basta",
            style="calm",
            voice="mine",
        )
        done = read_until(ws, lambda m: m["type"] == "voice" and m["ok"])
    assert done["voice"] == "mine" and engine.tts.voice == "mine"
    assert engine.player.gain == 0.5 and engine.echo.ratio == 3.0
    assert (engine.tts.chunk, engine.tts.temperature) == (4, 0.5)
    assert engine.barge_ms == 400 and engine.stop_words == ["halt", "basta"]
    assert engine.tts.style.startswith("Speak very calmly")
    assert service.settings["voice"] == "mine"


def test_a_bad_setting_is_reported_and_the_others_count(ready):
    service, http = ready
    with http.websocket_connect(WS, headers=HUD) as ws:
        settings(ws, volume="loud", chunk=4, voice="mine")
        trouble = read_until(ws, lambda m: m["type"] == "voice" and m["ok"] is False)
    assert "volume" in trouble["msg"]
    assert service.engine.tts.chunk == 4 and service.engine.tts.voice == "mine"


def test_a_voice_that_does_not_load_keeps_the_old_one(ready):
    service, http = ready
    service.engine.tts.voices["broken"] = {"kind": "custom", "label": "B", "desc": ""}
    with http.websocket_connect(WS, headers=HUD) as ws:
        settings(ws, voice="broken")
        trouble = read_until(ws, lambda m: m["type"] == "voice" and m["ok"] is False)
    assert trouble["voice"] == "jarvis" and "no such recording" in trouble["msg"]
    assert service.requested_voice == "jarvis"


def test_style_change_while_a_voice_loads_keeps_the_new_voice():
    # aiden was asked for and is still loading
    assert next_voice("aiden", None, True) == "aiden"
    assert next_voice("aiden", "david", False) == "david"  # changed your mind
    assert next_voice("aiden", "aiden", False) is None
    assert next_voice("aiden", None, False) is None


def test_switching_the_microphone_is_always_answered(ready):
    service, http = ready
    with http.websocket_connect(WS, headers=HUD) as ws:
        for kind, state in (("on", "listening"), ("on", "listening"), ("off", "idle")):
            ws.send_json({"type": kind})
            read_until(ws, lambda m: m == {"type": "state", "state": state})
            assert service.engine.listening is (kind == "on")


# ---------- mood ----------
class FakeMood:
    """Mood without a model: prepare() lasts until the test lets it go."""

    def __init__(self):
        self.wanted, self.status, self.msg, self.mb = False, "off", "", 0
        self.model = None
        self.preparing, self.downloaded = threading.Event(), threading.Event()
        self.switched = []

    def prepare(self):
        self.preparing.set()
        assert self.downloaded.wait(5)

    def switch(self):
        self.switched.append(self.wanted)
        self.status = "ready" if self.wanted else "off"


@pytest.fixture
def mood(ready):
    fake = FakeMood()
    ready[0].mood = fake
    yield fake
    fake.downloaded.set()


def is_mood(status):
    return lambda m: m["type"] == "mood_status" and m["status"] == status


def test_mood_reports_loading_until_it_is_ready(ready, mood):
    with ready[1].websocket_connect(WS, headers=HUD) as ws:
        settings(ws, mood=True)
        read_until(ws, is_mood("loading"))
        assert mood.switched == []  # nothing on the GPU before the download is done
        mood.downloaded.set()
        read_until(ws, is_mood("ready"))
        settings(ws, mood=True)  # already on: not loaded again
        settings(ws, mood=False)
        read_until(ws, is_mood("off"))
    assert mood.switched == [True, False]


def test_mood_switched_off_during_the_download_stays_off(ready, mood):
    with ready[1].websocket_connect(WS, headers=HUD) as ws:
        settings(ws, mood=True)
        assert mood.preparing.wait(5)
        settings(ws, mood=False)
        wait_for(lambda: mood.switched == [False])
        mood.downloaded.set()
        wait_for(lambda: len(mood.switched) == 2)
    assert mood.switched == [False, False] and mood.status == "off"


# ---------- clips ----------
def test_upload_rename_use_and_delete(ready, home):
    service, http = ready
    added = http.post("/upload?name=bob.wav", headers=HUD, content=sound(4)).json()
    assert added == {"ok": True, "id": "clip_bob", "label": "BOB", "file": "bob.wav"}
    service.engine.ears.stt.text = "good evening"
    with http.websocket_connect(WS, headers=HUD) as ws:
        settings(ws, voice="clip_bob")
        read_until(ws, lambda m: m["type"] == "voice" and m["ok"])
    assert service.engine.tts.voices["clip_bob"]["ref_text"] == "good evening"
    url = "/voice?id=clip_bob&action="
    assert http.post(url + "rename&label=Uncle", headers=HUD).json()["ok"]
    assert not http.post(url + "delete", headers=HUD).json()["ok"]  # in use
    service.requested_voice = "jarvis"
    assert http.post(url + "delete", headers=HUD).json() == {
        "ok": True,
        "msg": "DELETED",
    }
    assert not list(home.iterdir())


def test_upload_limits(ready, home, monkeypatch):
    http = ready[1]
    monkeypatch.setattr(hud_server, "MAX_UPLOAD", 100)
    monkeypatch.setattr(hud_server, "MAX_MOOD_CLIP", 100)
    big = http.post("/upload", headers=HUD, content=bytes(101))
    assert big.status_code == 200 and "too big" in big.json()["msg"]
    assert http.post("/mood", headers=HUD, content=bytes(101)).status_code == 413
    assert http.post("/mood", headers=HUD, content=b"x").status_code == 422
    bad = http.post("/upload", headers=HUD, content=b"x").json()
    assert bad["ok"] is False and "cannot read" in bad["msg"]


# ---------- /wav ----------
def test_wav_is_a_sound_file_of_the_whole_text(ready):
    service, http = ready
    ask = {"text": "Hello there, sir. It is 5% colder.", "lang": "en"}
    r = http.post("/wav", headers=HUD, json=ask)
    assert r.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(r.content)) as w:
        assert (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, 24000)
        assert w.getnframes() == 2400 * (1 + 2)
    assert service.engine.tts.spoken == [
        ("Hello there, sir.", ""),
        ("It is 5 percent colder.", ""),
    ]


def test_wav_limits_and_errors(ready):
    service, http = ready
    tts = service.engine.tts
    assert http.post("/wav", headers=HUD, json={"text": " "}).status_code == 400
    assert http.post("/wav", headers=HUD, json=["no object"]).status_code == 400
    assert http.post("/wav", headers=HUD, content=b"{half").status_code == 400
    http.post("/wav", headers=HUD, json={"text": "word " * 1000})
    assert sum(len(text) + 1 for text, _ in tts.spoken) <= hud_server.MAX_TEXT + 1
    tts.bad_word = "Hello"
    r = http.post("/wav", headers=HUD, json={"text": "Hello"})
    assert r.status_code == 500 and r.json() == {"msg": "the voice failed"}


def test_wav_of_nothing_is_still_a_valid_file():
    with wave.open(io.BytesIO(wav_bytes(FakeTTS(), "...", "en"))) as w:
        assert w.getnframes() == 1


# ---------- phone ----------
def test_phone_hears_and_speaks_with_the_shared_voice(ready, monkeypatch):
    service, http = ready
    monkeypatch.setattr(hud_server, "Silero", lambda: ears().vad)
    with http.websocket_connect("ws://127.0.0.1/phone", headers=HUD) as ws:
        assert ws.receive_json()["type"] == "hello"
        ws.send_json({"type": "on"})
        ws.send_bytes(np.zeros(512, "<i2").tobytes())
        ws.send_json({"type": "say", "id": 1, "text": "Hello.", "mood_style": "sad"})
        sound_bytes, said = 0, None
        while said is None:
            m = ws.receive()
            if m.get("bytes"):
                sound_bytes += len(m["bytes"])
            elif json.loads(m["text"])["type"] == "said":
                said = json.loads(m["text"])
    assert said == {"type": "said", "id": 1, "interrupted": False}
    assert sound_bytes >= 2400 * 2
    assert service.engine.tts.spoken == [("Hello.", "sad")]
    wait_for(lambda: not service.phones)


def test_bad_numbers_are_named():
    values, bad = parse_numbers({"volume": "80", "chunk": None, "x": 1})
    assert values == {"volume": 80.0} and bad == ["chunk"]
