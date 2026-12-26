"""What the engine needs from its parts, so tests can use small fakes."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator, Mapping
from typing import Any, Protocol

import numpy as np
import numpy.typing as npt

from .config import VoiceSpec

Audio = npt.NDArray[np.float32]
AudioChunk = tuple[Audio, int]  # samples, sample rate
Message = dict[str, Any]  # one JSON message to or from the HUD


class SpeechToText(Protocol):
    def transcribe(self, audio: Audio) -> tuple[str, str]:
        """16 kHz mono -> (text, language code)."""


class VoiceActivity(Protocol):
    def prob(self, frame: Audio) -> float:
        """Probability of speech in one microphone frame."""


class MicFrames(Protocol):
    def frames(self) -> AsyncIterator[Audio]:
        """Microphone sound, one VAD frame at a time."""


class TextToSpeech(Protocol):
    """style, temperature and chunk belong to all clients of the shared voice."""

    voices: Mapping[str, VoiceSpec]
    voice: str
    style: str
    temperature: float
    chunk: int

    def set_voice(self, name: str) -> None: ...

    def stream(
        self, text: str, lang: str = "en", mood_style: str = ""
    ) -> Iterator[AudioChunk]:
        """Sound piece by piece. mood_style counts for this text only."""

    def synth(self, text: str, lang: str = "en") -> AudioChunk: ...


class ChatModel(Protocol):
    reasoning_chars: int

    def stream(self, messages: list[dict[str, str]]) -> AsyncIterator[str]: ...
