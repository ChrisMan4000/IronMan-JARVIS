"""Qwen3-TTS with three voice kinds, plus a Windows SAPI fallback for quick tests.
Note: the qwen-tts package makes audio per call (not token streaming). We call it per sentence,
so the first sentence plays while the next is made. A call already running cannot be aborted;
its audio is simply thrown away when an interrupt happened (generation id check)."""
import threading
from pathlib import Path

import numpy as np

from .config import ROOT

LANG = {"de": "German", "en": "English"}


class QwenTTS:
    def __init__(self, cfg):
        import torch
        self.torch = torch
        self.cfg = cfg
        self.voices = cfg["voices"]
        self.models = {}           # kind -> loaded model (only one kept in VRAM)
        self.prompts = {}          # voice name -> clone prompt
        self.lock = threading.Lock()
        self.voice = None
        self.set_voice(cfg.get("start_voice", "jarvis"))
        self.synth("Ready.", "en")          # warm-up: first GPU call is always slow

    def _model(self, which):
        if which not in self.models:
            for k in list(self.models):           # free VRAM before loading another checkpoint
                del self.models[k]
            self.torch.cuda.empty_cache()
            from qwen_tts import Qwen3TTSModel
            self.models[which] = Qwen3TTSModel.from_pretrained(
                self.cfg[which + "_model"], device_map=self.cfg["device"],
                dtype=self.torch.bfloat16, attn_implementation="sdpa")
        return self.models[which]

    def set_voice(self, name):
        v = self.voices[name]
        with self.lock:
            if v["kind"] in ("design", "clone") and name not in self.prompts:
                ref = ROOT / v["ref_audio"] if v["kind"] == "clone" else ROOT / "voices" / f"_{name}_design.wav"
                if v["kind"] == "design" and not ref.exists():
                    import soundfile as sf
                    wavs, sr = self._model("design").generate_voice_design(
                        text=v["ref_text"], language="English", instruct=v["instruct"])
                    ref.parent.mkdir(exist_ok=True)
                    sf.write(str(ref), wavs[0], sr)
                if not ref.exists():
                    raise FileNotFoundError(f"Voice '{name}': put your recording at {ref}")
                rt = v.get("ref_text") or None
                self.prompts[name] = self._model("base").create_voice_clone_prompt(
                    ref_audio=str(ref), ref_text=rt, x_vector_only_mode=rt is None)
            self._model("custom" if v["kind"] == "custom" else "base")
            self.voice = name

    def synth(self, text, lang="en"):
        v = self.voices[self.voice]
        language = LANG.get(lang, "Auto")
        with self.lock:
            if v["kind"] == "custom":
                kw = {"instruct": v["instruct"]} if v.get("instruct") else {}
                wavs, sr = self._model("custom").generate_custom_voice(
                    text=text, language=language, speaker=v["speaker"], **kw)
            else:
                wavs, sr = self._model("base").generate_voice_clone(
                    text=text, language=language, voice_clone_prompt=self.prompts[self.voice])
        return np.asarray(wavs[0], dtype=np.float32), sr


class SapiTTS:
    """Windows built-in voice. No GPU, robotic, only to test the barge-in loop quickly."""

    def __init__(self, cfg):
        self.voices = cfg["voices"]
        self.voice = cfg.get("start_voice", "jarvis")

    def set_voice(self, name):
        self.voice = name

    def synth(self, text, lang="en"):
        import tempfile, os
        import soundfile as sf
        import pyttsx3
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        eng = pyttsx3.init()
        eng.save_to_file(text, path)
        eng.runAndWait()
        data, sr = sf.read(path, dtype="float32")
        os.remove(path)
        return (data if data.ndim == 1 else data[:, 0]), sr


class FastTTS:
    """faster-qwen3-tts: same Qwen3-TTS models, CUDA graphs, REAL streaming (audio chunks while
    generating). Stopping the loop between chunks stops the GPU work = true TTS cancel."""

    def __init__(self, cfg):
        import torch
        self.torch = torch
        self.cfg = cfg
        self.voices = cfg["voices"]
        self.models = {}
        self.refs = {}             # voice -> (wav path, ref_text)
        self.lock = threading.Lock()
        self.chunk = int(cfg.get("chunk_size", 8))
        self.style = ""            # e.g. "Speak in a very dramatic, theatrical way."
        self.mood_style = ""       # per answer, from the HUD (VOICE FOLLOWS); a chosen style wins
        self.temperature = 0.9
        # clones of your clips: 0.7 keeps one voice from sentence to sentence (measured 2026-12-17 on 18 sentences:
        # pitch spread between sentences 46 Hz at 0.9, 25 Hz at 0.7 with a clean single-take clip)
        self.clone_temperature = 0.7
        self.voice = None
        self.set_voice(cfg.get("start_voice", "jarvis"))
        for _ in self.stream("Ready.", "en"):
            pass                   # warm-up

    def _model(self, which):
        if which not in self.models:
            for k in list(self.models):
                del self.models[k]
            self.torch.cuda.empty_cache()
            from faster_qwen3_tts import FasterQwen3TTS
            self.models[which] = FasterQwen3TTS.from_pretrained(self.cfg[which + "_model"])
        return self.models[which]

    def _key(self, name):
        return name

    def _styled_design(self, v):
        """A designed voice with a style speaks straight from the VoiceDesign model (description + style).
        2026-12-17: the old way baked the style into the cached clip and cloned that clip with the Base model;
        measured on the RTX 5090, the clone lost the style (same length for 'very fast' and 'very slowly')."""
        return v["kind"] == "design" and bool(self.style)

    def set_voice(self, name):
        v = self.voices[name]
        key = self._key(name)
        with self.lock:
            if self._styled_design(v):
                self._model("design")
                self.voice = name
                return
            if v["kind"] in ("design", "clone") and key not in self.refs:
                ref = Path(v["ref_audio"]) if v["kind"] == "clone" else ROOT / "voices" / f"_{key}_design.wav"
                if not ref.is_absolute():
                    ref = ROOT / ref
                if v["kind"] == "design" and not ref.exists():
                    import soundfile as sf
                    wavs, sr = self._model("design").generate_voice_design(
                        text=v["ref_text"], instruct=v["instruct"], language="English")
                    ref.parent.mkdir(exist_ok=True)
                    sf.write(str(ref), np.asarray(wavs[0]).reshape(-1), sr)
                if not ref.exists():
                    raise FileNotFoundError(f"Voice '{name}': put your recording at {ref}")
                self.refs[key] = (str(ref), v.get("ref_text") or "")
            self._model("custom" if v["kind"] == "custom" else "base")
            self.voice = name

    def stream(self, text, lang="en"):
        v = self.voices[self.voice]
        language = LANG.get(lang, "English")
        with self.lock:
            if self._styled_design(v):
                gen = self._model("design").generate_voice_design_streaming(
                    text=text, instruct=v["instruct"] + " " + self.style, language=language,
                    chunk_size=self.chunk, temperature=self.temperature)
            elif v["kind"] == "custom":
                ins = " ".join(x for x in (v.get("instruct"), self.style or self.mood_style) if x) or None
                gen = self._model("custom").generate_custom_voice_streaming(
                    text=text, speaker=v["speaker"], language=language, instruct=ins,
                    chunk_size=self.chunk, temperature=self.temperature)
            else:
                ref, rt = self.refs[self._key(self.voice)]
                gen = self._model("base").generate_voice_clone_streaming(
                    text=text, language=language, ref_audio=ref, ref_text=rt, xvec_only=not rt,
                    chunk_size=self.chunk, append_silence=False, temperature=self.clone_temperature)
            try:
                for audio, sr, _ in gen:
                    yield np.asarray(audio, dtype=np.float32).reshape(-1), sr
            finally:
                gen.close()

    def synth(self, text, lang="en"):
        parts, sr = [], 24000
        for a, sr in self.stream(text, lang):
            parts.append(a)
        return (np.concatenate(parts) if parts else np.zeros(1, np.float32)), sr


def make(cfg):
    e = cfg.get("engine")
    return SapiTTS(cfg) if e == "sapi" else QwenTTS(cfg) if e == "qwen" else FastTTS(cfg)
