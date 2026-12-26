"""Qwen3-TTS with three voice kinds, plus a Windows SAPI fallback for quick tests."""

from __future__ import annotations

import os
import tempfile
import threading
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from .config import ROOT, TtsConfig, VoiceSpec
from .interfaces import Audio, AudioChunk, TextToSpeech

LANG = {"de": "German", "en": "English"}


class SapiTTS:
    """Windows built-in voice. No GPU, robotic, only to test the barge-in loop quickly.
    It has one way of speaking: style, temperature and chunk change nothing."""

    def __init__(self, cfg: TtsConfig, voices: Mapping[str, VoiceSpec]) -> None:
        self.voices = voices
        self.voice = cfg.get("start_voice", "jarvis")
        self.style = ""
        self.temperature = 0.0
        self.chunk = 0

    def set_voice(self, name: str) -> None:
        self.voice = name

    def stream(
        self, text: str, lang: str = "en", mood_style: str = ""
    ) -> Iterator[AudioChunk]:
        yield self.synth(text, lang)

    def synth(self, text: str, lang: str = "en") -> AudioChunk:
        import pyttsx3

        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            speaker = pyttsx3.init()
            speaker.save_to_file(text, path)
            speaker.runAndWait()
            data, sr = sf.read(path, dtype="float32")
        finally:
            os.remove(path)
        return (data if data.ndim == 1 else data[:, 0]), sr


class FastTTS:
    """faster-qwen3-tts: CUDA graphs and real streaming (sound while generating).
    Stopping the loop between chunks stops the GPU work = true TTS cancel."""

    def __init__(self, cfg: TtsConfig, voices: Mapping[str, VoiceSpec]) -> None:
        import torch

        self.torch = torch
        self.checkpoints = {
            "base": cfg["base_model"],
            "design": cfg["design_model"],
            "custom": cfg["custom_model"],
        }
        self.voices = voices
        self.models: dict[str, Any] = {}  # only one kept in GPU memory
        self.refs: dict[str, tuple[str, str]] = {}  # voice -> (wav path, its words)
        self.lock = threading.Lock()
        self.chunk = int(cfg.get("chunk_size", 8))
        self.style = ""  # e.g. "Speak in a very dramatic, theatrical way."
        self.temperature = 0.9
        # Clones of your clips: 0.7 keeps one voice from sentence to sentence
        # (pitch spread between sentences 46 Hz at 0.9, 25 Hz at 0.7).
        self.clone_temperature = 0.7
        self.voice = ""
        self.set_voice(cfg.get("start_voice", "jarvis"))
        self.synth("Ready.", "en")  # warm-up: the first GPU call is always slow

    def _model(self, which: str) -> Any:
        if which not in self.models:
            self.models.clear()
            self.torch.cuda.empty_cache()
            from faster_qwen3_tts import FasterQwen3TTS

            checkpoint = self.checkpoints[which]
            self.models[which] = FasterQwen3TTS.from_pretrained(checkpoint)
        return self.models[which]

    def _styled_design(self, voice: VoiceSpec) -> bool:
        """A designed voice with a style speaks straight from the VoiceDesign model
        (description + style): a clone of a styled clip loses the style."""
        return voice["kind"] == "design" and bool(self.style)

    def _reference_clip(self, name: str, voice: VoiceSpec) -> Path:
        """The recording to clone. A designed voice makes its own, once."""
        if voice["kind"] == "clone":
            ref = ROOT / voice["ref_audio"]  # an absolute path stays as it is
        else:
            ref = ROOT / "voices" / f"_{name}_design.wav"
            if not ref.exists():
                self._make_design_clip(voice, ref)
        if not ref.exists():
            raise FileNotFoundError(f"Voice '{name}': put your recording at {ref}")
        return ref

    def _make_design_clip(self, voice: VoiceSpec, ref: Path) -> None:
        wavs, sr = self._model("design").generate_voice_design(
            text=voice["ref_text"], instruct=voice["instruct"], language="English"
        )
        ref.parent.mkdir(exist_ok=True)
        sf.write(str(ref), np.asarray(wavs[0]).reshape(-1), sr)

    def _remember_ref(self, name: str, voice: VoiceSpec) -> None:
        ref = self._reference_clip(name, voice)
        self.refs[name] = (str(ref), voice.get("ref_text") or "")

    def set_voice(self, name: str) -> None:
        voice = self.voices[name]
        with self.lock:
            if self._styled_design(voice):
                self._model("design")
            elif voice["kind"] == "custom":
                self._model("custom")
            else:
                self._remember_ref(name, voice)
                self._model("base")
            self.voice = name

    def _start(self, text: str, language: str, mood_style: str) -> Any:
        """Start the model that speaks the current voice; returns its generator."""
        voice = self.voices[self.voice]
        if self._styled_design(voice):
            return self._model("design").generate_voice_design_streaming(
                text=text,
                instruct=voice["instruct"] + " " + self.style,
                language=language,
                chunk_size=self.chunk,
                temperature=self.temperature,
            )
        if voice["kind"] == "custom":
            # a style chosen in the settings wins over the mood of one answer
            wishes = (voice.get("instruct"), self.style or mood_style)
            return self._model("custom").generate_custom_voice_streaming(
                text=text,
                speaker=voice["speaker"],
                language=language,
                instruct=" ".join(w for w in wishes if w) or None,
                chunk_size=self.chunk,
                temperature=self.temperature,
            )
        if self.voice not in self.refs:  # was chosen with a style, now without one
            self._remember_ref(self.voice, voice)
        ref, ref_text = self.refs[self.voice]
        return self._model("base").generate_voice_clone_streaming(
            text=text,
            language=language,
            ref_audio=ref,
            ref_text=ref_text,
            xvec_only=not ref_text,
            chunk_size=self.chunk,
            append_silence=False,
            temperature=self.clone_temperature,
        )

    def stream(
        self, text: str, lang: str = "en", mood_style: str = ""
    ) -> Iterator[AudioChunk]:
        with self.lock:
            chunks = self._start(text, LANG.get(lang, "English"), mood_style)
            try:
                for audio, sr, _ in chunks:
                    yield np.asarray(audio, dtype=np.float32).reshape(-1), sr
            finally:
                chunks.close()

    def synth(self, text: str, lang: str = "en") -> AudioChunk:
        parts: list[Audio] = []
        sr = 24000
        for audio, sr in self.stream(text, lang):
            parts.append(audio)
        return (np.concatenate(parts) if parts else np.zeros(1, np.float32)), sr


def make_tts(cfg: TtsConfig, voices: Mapping[str, VoiceSpec]) -> TextToSpeech:
    if cfg.get("engine") == "sapi":
        return SapiTTS(cfg, voices)
    return FastTTS(cfg, voices)
