"""config.toml: its sections and what each one holds."""

from __future__ import annotations

from pathlib import Path
from typing import Literal, NotRequired, TypedDict, cast

import tomllib

from .logs import log

ROOT = Path(__file__).resolve().parent.parent
VoiceKind = Literal["design", "custom", "clone"]
NEEDED: dict[VoiceKind, tuple[str, ...]] = {
    "design": ("instruct", "ref_text"),
    "custom": ("speaker",),
    "clone": ("ref_audio",),
}


class VoiceSpec(TypedDict):
    """One voice. kind = design (from a description), custom (character), clone."""

    kind: VoiceKind
    ref_audio: NotRequired[str]
    ref_text: NotRequired[str]
    instruct: NotRequired[str]
    speaker: NotRequired[str]
    aliases: NotRequired[list[str]]


class HudVoice(VoiceSpec):
    """A voice as the HUD lists it."""

    label: str
    desc: str


class LlmConfig(TypedDict):
    system_prompt: str
    url: str
    model: NotRequired[str]
    temperature: NotRequired[float]
    no_think: NotRequired[bool]
    max_tokens: NotRequired[int]
    max_history: NotRequired[int]


class SttConfig(TypedDict):
    model: str
    device: str
    compute_type: str
    language: NotRequired[str]


class VadConfig(TypedDict):
    threshold: float
    barge_in_threshold: float
    barge_in_min_ms: int
    end_silence_ms: int
    min_utterance_ms: int
    echo_ratio: NotRequired[float]


class AudioConfig(TypedDict):
    input_device: str | int
    output_device: str | int


class AecConfig(TypedDict, total=False):
    enabled: bool
    delay_ms: int
    noise_suppression: bool


class TtsConfig(TypedDict):
    base_model: str
    design_model: str
    custom_model: str
    engine: NotRequired[str]
    chunk_size: NotRequired[int]
    start_voice: NotRequired[str]


class Config(TypedDict):
    llm: LlmConfig
    stt: SttConfig
    vad: VadConfig
    audio: AudioConfig
    tts: TtsConfig
    voices: dict[str, VoiceSpec]
    aec: NotRequired[AecConfig]
    stop_words: NotRequired[list[str]]


def voice_problem(spec: VoiceSpec) -> str:
    """What is wrong with a voice of config.toml, or ""."""
    needed = NEEDED.get(spec.get("kind"))
    if needed is None:
        return "kind must be one of: " + ", ".join(NEEDED)
    missing = [key for key in needed if not spec.get(key)]
    return "it needs " + ", ".join(missing) if missing else ""


def load(path: str | Path | None = None) -> Config:
    """config.toml; a voice that cannot work is left out, so the others still do."""
    with open(path or ROOT / "config.toml", "rb") as f:
        cfg = cast(Config, tomllib.load(f))
    for name, spec in list(cfg["voices"].items()):
        if problem := voice_problem(spec):
            log(f"config.toml: voice '{name}' left out, {problem}")
            del cfg["voices"][name]
    return cfg
