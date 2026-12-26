# New file for the IronMan J.A.R.V.I.S. project (see NOTICE). Optional GPU voice: needs
# chatterbox-tts and CUDA PyTorch (tools/voice-setup.ps1 installs them).
"""Chatterbox TTS backend: zero-shot multilingual speech from Resemble AI.

The voice is copied from a short audio clip: pass its path (.wav/.mp3/.flac), or its
name in ~/.openjarvis/voices, as voice_id; without one the model's built-in voice is
used. Chatterbox has no speed setting; speed (speaking pace) is applied afterwards with
a pitch-keeping time stretch. stream() sends sound while it is still being made. Heavy
packages (torch, chatterbox) are imported only when speech is made.
"""

from __future__ import annotations

import importlib.util
import io
import json
import logging
import threading
from collections.abc import Iterator
from contextlib import closing
from typing import Any

from openjarvis.core.registry import TTSRegistry
from openjarvis.speech.tts import TTSBackend, TTSResult

from openjarvis.speech import chatterbox_model, voice_log
from openjarvis.speech.chatterbox_audio import (
    SAMPLE_RATE,
    Samples,
    change_pace,
    silence,
    to_pcm16,
)
from openjarvis.speech.chatterbox_clips import find_clip, studio_effect, voice_names
from openjarvis.speech.chatterbox_model import (
    ChatterboxModel,
    MultilingualModel,
    SpeechSettings,
    TurboModel,
)
from openjarvis.tools import jarvis_home

logger = logging.getLogger(__name__)

EXAGGERATION = 1.0  # emotion strength; 1.5 added stray sounds with the cloned voice
TEMPERATURE = 0.6  # lower than Chatterbox's 0.8: less mumbling after the sentence
NOTHING_TO_SAY_SECONDS = 0.1

HUD_SETTINGS = jarvis_home.path("hud-settings.json")


def hud_settings() -> dict[str, Any]:
    """Settings saved by the HUD settings panel (empty dict if none)."""
    try:
        with open(HUD_SETTINGS, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _supported_language(language: str) -> str:
    """The language itself, or English when Chatterbox cannot speak it."""
    try:
        from chatterbox.mtl_tts import SUPPORTED_LANGUAGES
    except ImportError:  # not installed: loading the model reports that
        return language
    return language if language in SUPPORTED_LANGUAGES else "en"


def _has_words(text: str) -> bool:
    """False for marks only, such as "~~": Chatterbox would mumble for seconds."""
    return any(c.isalnum() for c in text)


@TTSRegistry.register("chatterbox")
class ChatterboxTTSBackend(TTSBackend):
    """Chatterbox TTS: zero-shot multilingual TTS via Resemble AI models."""

    backend_id = "chatterbox"

    def __init__(
        self, *, model_path: str = "", device: str = "auto", language_id: str = "en"
    ) -> None:
        voice_log.start()
        if model_path:
            logger.warning(
                "Chatterbox: model_path is ignored, the weights come from Hugging Face"
            )
        self._device = device
        self._language_id = language_id
        self._loaded: ChatterboxModel | None = None
        # one GPU model: load and generate one request at a time
        self._lock = threading.Lock()

    def _ensure_model(self) -> ChatterboxModel:
        """The model chosen in the HUD settings (call with self._lock held).

        "turbo" = Turbo 350M, "v2" / "v3" = Multilingual with these weights (default
        v3). Only one model stays in graphics memory.
        """
        want = str(hud_settings().get("tts_model", "v3")).lower()
        model_class = TurboModel if want == "turbo" else MultilingualModel
        if not isinstance(self._loaded, model_class):
            if self._loaded is not None:
                self._loaded = None
                chatterbox_model.free_gpu_memory()
            self._loaded = model_class.load(self._device)
        self._loaded.use_weights(want)
        return self._loaded

    def _reset_model(self) -> None:
        """Drop the model and free graphics memory; the next request loads it again."""
        with self._lock:
            self._loaded = None
        chatterbox_model.free_gpu_memory()

    def _settings(
        self,
        exaggeration: float | None,
        temperature: float | None,
        language_id: str | None,
    ) -> SpeechSettings:
        """The request's values, else those of the HUD settings, else the defaults."""
        saved = hud_settings()
        if exaggeration is None:
            exaggeration = saved.get("exaggeration", EXAGGERATION)
        if temperature is None:
            temperature = saved.get("temperature", TEMPERATURE)
        own_language = self._language_id or "en"
        language = (language_id or saved.get("tts_language") or own_language).lower()
        if language == "auto":
            language = own_language
        return SpeechSettings(
            exaggeration=min(2.0, max(0.25, float(exaggeration))),
            temperature=min(1.5, max(0.05, float(temperature))),
            language=_supported_language(language),
        )

    def _generate(
        self, text: str, clip: str | None, settings: SpeechSettings
    ) -> tuple[Samples, str]:
        """The whole text as sound, and the language it was spoken in."""
        with self._lock:
            model = self._ensure_model()
            model.prepare(clip, settings.exaggeration)
            samples = model.generate(text, settings)
            return samples, model.spoken_language(settings.language)

    def synthesize(
        self,
        text: str,
        *,
        voice_id: str = "",
        speed: float = 1.0,
        output_format: str = "wav",
        exaggeration: float | None = None,
        temperature: float | None = None,
        language_id: str | None = None,
    ) -> TTSResult:
        """Speak text in the voice of the voice_id clip (or the default voice).

        A model that fails is dropped, loaded again and tried once more.
        """
        import soundfile as sf

        clip = find_clip(voice_id)
        settings = self._settings(exaggeration, temperature, language_id)
        if _has_words(text):
            samples, language = self._generate_with_retry(text, clip, settings)
        else:
            samples, language = silence(NOTHING_TO_SAY_SECONDS), settings.language
        effect = studio_effect(clip)
        if effect is not None:
            samples = effect.process(samples)
        samples = change_pace(samples, speed)
        loaded = self._loaded
        buf = io.BytesIO()
        sf.write(buf, samples, SAMPLE_RATE, format=output_format.upper())
        return TTSResult(
            audio=buf.getvalue(),
            format=output_format,
            duration_seconds=len(samples) / SAMPLE_RATE,
            voice_id=voice_id or "default",
            sample_rate=SAMPLE_RATE,
            metadata={
                "backend": "chatterbox",
                "lang_id": language,
                "t3": loaded.t3_version if loaded else "",
            },
        )

    def _generate_with_retry(
        self, text: str, clip: str | None, settings: SpeechSettings
    ) -> tuple[Samples, str]:
        try:
            return self._generate(text, clip, settings)
        except Exception:
            logger.exception(
                "Chatterbox: synthesis failed, reloading the model and trying once more"
            )
        # outside the except block: the error would keep the broken model in memory
        self._reset_model()
        try:
            return self._generate(text, clip, settings)
        except Exception:
            self._reset_model()
            raise

    def stream(
        self,
        text: str,
        *,
        voice_id: str = "",
        speed: float = 1.0,
        exaggeration: float | None = None,
        temperature: float | None = None,
        language_id: str | None = None,
    ) -> Iterator[bytes]:
        """Yield 16-bit mono PCM bytes (24 kHz) while the speech is still being made.

        A model that fails is dropped. Before any sound it is loaded again and tried
        once more; after the first sound, or when it fails twice, the error is raised.
        """
        clip = find_clip(voice_id)
        settings = self._settings(exaggeration, temperature, language_id)
        if not _has_words(text):
            yield to_pcm16(silence(NOTHING_TO_SAY_SECONDS))
            return
        heard = False
        try:
            with closing(self._stream_once(text, clip, speed, settings)) as chunks:
                for chunk in chunks:
                    heard = True
                    yield chunk
            return
        except Exception:
            if heard:
                self._reset_model()
                raise
            logger.exception(
                "Chatterbox stream: failed before any sound, reloading the model"
                " and trying once more"
            )
        # outside the except block: the error would keep the broken model in memory
        self._reset_model()
        try:
            yield from self._stream_once(text, clip, speed, settings)
        except Exception:
            self._reset_model()
            raise

    def _stream_once(
        self, text: str, clip: str | None, speed: float, settings: SpeechSettings
    ) -> Iterator[bytes]:
        effect = studio_effect(clip)  # one for the whole text: it remembers its echo
        with self._lock:
            model = self._ensure_model()
            model.prepare(clip, settings.exaggeration)
            # closed before the lock is released: the model must have stopped by then
            with closing(model.stream(text, settings)) as pieces:
                for samples in pieces:
                    if effect is not None:
                        samples = effect.process(samples)
                    yield to_pcm16(change_pace(samples, speed))

    def available_voices(self) -> list[str]:
        """Built-in voice plus every clip in ~/.openjarvis/voices."""
        return voice_names()

    def health(self) -> bool:
        """True when chatterbox-tts is installed (checked without importing torch)."""
        try:
            return importlib.util.find_spec("chatterbox") is not None
        except (ImportError, ValueError):
            return False
