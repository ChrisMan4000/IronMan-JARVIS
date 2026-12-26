"""The thin layers around the big packages, with small stand-ins for those packages."""

import sys
from types import ModuleType, SimpleNamespace

import httpx
import numpy as np
import pytest
import soundfile as sf
from jarvis_voice import tts as tts_module
from jarvis_voice.aec import FRAME, MAX_LAG_FRAMES, Aec
from jarvis_voice.llm import LMStudio
from jarvis_voice.stt import Whisper
from jarvis_voice.tts import FastTTS, SapiTTS, make_tts
from jarvis_voice.vad import Silero


def module(monkeypatch, name, **members):
    mod = ModuleType(name)
    vars(mod).update(members)
    monkeypatch.setitem(sys.modules, name, mod)
    return mod


# ---------- LM Studio ----------
def studio(reply, **cfg):
    seen = []

    def handle(request):
        seen.append(request)
        return reply if isinstance(reply, httpx.Response) else reply(request)

    cfg = {"url": "http://lm/v1/", "system_prompt": ""} | cfg
    return LMStudio(cfg, transport=httpx.MockTransport(handle)), seen


@pytest.mark.asyncio
async def test_llm_stream_gives_text_and_counts_thinking():
    lines = [
        ": keep-alive",
        'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}',
        'data: {"choices":[{"delta":{"content":"Good "}}]}',
        "data: not json",
        'data: {"choices":[{"delta":null}]}',
        'data: {"choices":[]}',
        'data: {"choices":[{"delta":{"content":"evening"}}]}',
        "data: [DONE]",
        'data: {"choices":[{"delta":{"content":"never"}}]}',
    ]
    llm, seen = studio(httpx.Response(200, text="\n\n".join(lines)), model="m")
    assert [t async for t in llm.stream([])] == ["Good ", "evening"]
    assert llm.reasoning_chars == 3
    assert str(seen[0].url) == "http://lm/v1/chat/completions"
    assert b'"enable_thinking":false' in seen[0].content.replace(b" ", b"")


@pytest.mark.asyncio
async def test_llm_error_event_is_not_an_empty_answer():
    body = 'data: {"error":{"message":"context too small"}}\n\n'
    llm, _ = studio(httpx.Response(200, text=body), model="m")
    with pytest.raises(RuntimeError, match="context too small"):
        [t async for t in llm.stream([])]


@pytest.mark.asyncio
async def test_llm_takes_the_first_chat_model():
    models = {"data": [{"id": "text-embed-x"}, {"id": "gemma"}]}
    llm, seen = studio(httpx.Response(200, json=models))
    assert await llm.resolve_model() == "gemma"
    assert await llm.resolve_model() == "gemma" and len(seen) == 1
    llm, _ = studio(httpx.Response(200, json={"data": [{"id": "text-embed-x"}]}))
    with pytest.raises(RuntimeError, match="no model loaded"):
        await llm.resolve_model()


# ---------- Whisper, VAD ----------
def test_whisper_joins_segments_and_warms_up(monkeypatch):
    calls = []

    class Model:
        def __init__(self, name, **kw):
            self.name = name

        def transcribe(self, audio, **kw):
            calls.append((len(audio), kw["language"]))
            texts = [SimpleNamespace(text=t) for t in (" Hello ", " sir. ")]
            return iter(texts), SimpleNamespace(language=None)

    module(monkeypatch, "faster_whisper", WhisperModel=Model)
    cfg = {"model": "small", "device": "cpu", "compute_type": "int8", "language": ""}
    whisper = Whisper(cfg)
    assert calls == [(16000, None)]
    assert whisper.transcribe(np.zeros(8000, np.float32)) == ("Hello sir.", "en")


def test_silero_gives_the_probability_of_one_frame(monkeypatch):
    module(monkeypatch, "torch", from_numpy=lambda x: x)

    def model(frame, sr):
        assert sr == 16000 and frame.flags["C_CONTIGUOUS"]
        return np.float32(frame.max())

    module(monkeypatch, "silero_vad", load_silero_vad=lambda: model)
    frames = np.full((512, 2), 0.75, np.float32)
    assert Silero().prob(frames[:, 0]) == 0.75


# ---------- echo cancelling ----------
def test_aec_hears_the_speaker_first_and_returns_whole_frames(monkeypatch):
    order = []

    class AudioFrame:
        def __init__(self, data, sr, channels, samples):
            self.pcm = np.frombuffer(data, np.int16).copy()
            self.data = memoryview(self.pcm)

    class Processing:
        def __init__(self, **kw):
            pass

        def set_stream_delay_ms(self, ms):
            order.append(("delay", ms))

        def process_reverse_stream(self, frame):
            order.append(("far", len(frame.pcm)))

        def process_stream(self, frame):
            order.append(("near", len(frame.pcm)))
            frame.pcm //= 2

    rtc = SimpleNamespace(AudioProcessingModule=Processing, AudioFrame=AudioFrame)
    module(monkeypatch, "livekit", rtc=rtc)
    aec = Aec(120)
    aec.feed_far(np.zeros(FRAME * 2 + 10, np.float32))
    out = aec.process(np.full(FRAME + 50, 0.5, np.float32))
    assert order == [("delay", 120), ("far", FRAME), ("far", FRAME), ("near", FRAME)]
    assert len(out) == FRAME and abs(out[0] - 0.25) < 1e-3
    assert len(aec.process(np.zeros(FRAME - 50, np.float32))) == FRAME
    aec.feed_far(np.zeros(FRAME * (MAX_LAG_FRAMES + 20), np.float32))
    assert len(aec.far) == MAX_LAG_FRAMES


# ---------- voices ----------
class QwenModel:
    """Remembers what it was asked to speak."""

    loaded, calls = [], []

    def __init__(self, checkpoint):
        self.checkpoint = checkpoint

    @classmethod
    def from_pretrained(cls, checkpoint):
        cls.loaded.append(checkpoint)
        return cls(checkpoint)

    def generate_voice_design(self, **kw):
        return [np.zeros((1, 2400), np.float32)], 24000

    def _speak(self, **kw):
        self.calls.append((self.checkpoint, kw))
        for _ in range(2):
            yield np.zeros((1, 10)), 24000, None

    generate_voice_design_streaming = _speak
    generate_custom_voice_streaming = _speak
    generate_voice_clone_streaming = _speak


@pytest.fixture
def fast(monkeypatch, tmp_path):
    module(monkeypatch, "torch", cuda=SimpleNamespace(empty_cache=lambda: None))
    module(monkeypatch, "faster_qwen3_tts", FasterQwen3TTS=QwenModel)
    monkeypatch.setattr(tts_module, "ROOT", tmp_path)
    monkeypatch.setattr(QwenModel, "loaded", [])
    monkeypatch.setattr(QwenModel, "calls", [])
    cfg = {"base_model": "B", "design_model": "D", "custom_model": "C"}
    voices = {
        "jarvis": {"kind": "design", "instruct": "calm", "ref_text": "Hi."},
        "ryan": {"kind": "custom", "speaker": "Ryan", "instruct": "clear"},
        "mine": {"kind": "clone", "ref_audio": "voices/me.wav", "ref_text": ""},
    }
    return make_tts(cfg, voices)


def test_designed_voice_is_made_once_and_cloned(fast, tmp_path):
    assert isinstance(fast, FastTTS)
    assert QwenModel.loaded == ["D", "B"]  # the design clip first, then the clone
    clip = tmp_path / "voices" / "_jarvis_design.wav"
    assert sf.info(clip).frames == 2400
    checkpoint, call = QwenModel.calls[-1]
    assert checkpoint == "B" and call["ref_audio"] == str(clip)
    assert call["ref_text"] == "Hi." and not call["xvec_only"]
    pcm, sr = fast.synth("Two chunks.")
    assert pcm.shape == (20,) and pcm.dtype == np.float32 and sr == 24000


def test_mood_style_counts_for_one_text_and_a_chosen_style_wins(fast):
    fast.set_voice("ryan")

    def instruct(mood_style=""):
        list(fast.stream("Hi", "de", mood_style))
        checkpoint, call = QwenModel.calls[-1]
        assert checkpoint == "C" and call["language"] == "German"
        return call["instruct"]

    assert instruct("sad") == "clear sad"
    assert instruct() == "clear"
    fast.style = "angry"
    assert instruct("sad") == "clear angry"


def test_styled_design_speaks_from_the_design_model(fast):
    fast.style = "whisper"
    fast.set_voice("jarvis")
    list(fast.stream("Hi"))
    checkpoint, call = QwenModel.calls[-1]
    assert checkpoint == "D" and call["instruct"] == "calm whisper"


def test_style_taken_away_before_the_voice_is_set_again(fast):
    fast.style = "whisper"
    fast.set_voice("jarvis")
    fast.refs.clear()
    fast.style = ""
    list(fast.stream("Hi"))
    assert QwenModel.calls[-1][0] != "D"


def test_missing_recording_keeps_the_old_voice(fast, tmp_path):
    with pytest.raises(FileNotFoundError, match="me.wav"):
        fast.set_voice("mine")
    assert fast.voice == "jarvis"
    sf.write(tmp_path / "voices" / "me.wav", np.zeros(100), 16000)
    fast.set_voice("mine")
    list(fast.stream("Hi"))
    assert QwenModel.calls[-1][1]["xvec_only"] is True


def test_sapi_speaks_through_the_same_calls(monkeypatch, tmp_path):
    class Speaker:
        def save_to_file(self, text, path):
            self.job = path

        def runAndWait(self):
            sf.write(self.job, np.full((100, 2), 0.5), 22050)

    paths = []
    make_file = tts_module.tempfile.mkstemp

    def mkstemp(suffix):
        fd, path = make_file(suffix=suffix, dir=tmp_path)
        paths.append(path)
        return fd, path

    monkeypatch.setattr(tts_module.tempfile, "mkstemp", mkstemp)
    module(monkeypatch, "pyttsx3", init=Speaker)
    voice = make_tts({"engine": "sapi"}, {"jarvis": {"kind": "design"}})
    assert isinstance(voice, SapiTTS)
    ((pcm, sr),) = voice.stream("Hello", "en", "sad")
    assert pcm.shape == (100,) and sr == 22050
    assert paths and not list(tmp_path.iterdir())  # no temporary file left
