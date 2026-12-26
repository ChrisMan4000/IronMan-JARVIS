"""The Chatterbox models: loading, preparing a voice, making speech.

torch and chatterbox are imported only when a model is used.
"""

from __future__ import annotations

import copy
import gc
import logging
import os
from abc import ABC, abstractmethod
from collections.abc import Iterator
from typing import Any, NamedTuple

import numpy as np

from openjarvis.speech.chatterbox_audio import Samples, trim_tail

logger = logging.getLogger(__name__)

CFG_WEIGHT = 0.5  # how closely the speech follows the voice clip
T3_REPO = "ResembleAI/chatterbox"
T3_FILES = {"v2": "t3_mtl23ls_v2.safetensors", "v3": "t3_mtl23ls_v3.safetensors"}


class SpeechSettings(NamedTuple):
    exaggeration: float
    temperature: float
    language: str


def pick_device(wanted: str) -> str:
    """ "cuda" or "cpu"; anything else = the graphics card when there is one."""
    if wanted in ("cuda", "cpu"):
        return wanted
    import torch

    return "cuda" if torch.cuda.is_available() else "cpu"


def free_gpu_memory() -> None:
    """Give graphics memory back after a model was dropped."""
    gc.collect()
    try:
        import torch
    except ImportError:  # no torch: no model was on the graphics card
        return
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def _mono(wav: Any) -> Samples:
    """First channel of what generate() returned (torch tensor or numpy array)."""
    if hasattr(wav, "cpu"):
        wav = wav.cpu().numpy()
    return np.atleast_2d(wav)[0]


class ChatterboxModel(ABC):
    """A loaded model, its built-in voice and the voice it speaks with now."""

    t3_version = ""

    def __init__(self, model: Any) -> None:
        self.model = model
        self._built_in_voice = copy.deepcopy(model.conds)
        self._prepared: tuple[str | None, float] | None = None  # (clip, file time)

    @classmethod
    @abstractmethod
    def load(cls, device: str) -> ChatterboxModel:
        """Load the model; the first time downloads it from Hugging Face."""

    def use_weights(self, version: str) -> None:
        """Switch to other T3 weights, where the model has more than one set."""

    def prepare(self, clip: str | None, exaggeration: float) -> None:
        """Take over the voice of the clip (None = built-in), once per clip file."""
        changed = os.path.getmtime(clip) if clip and os.path.exists(clip) else 0
        if (clip, changed) == self._prepared:
            return
        if clip:
            self._prepare_clip(clip, exaggeration)
        else:
            self.model.conds = copy.deepcopy(self._built_in_voice)
        self._prepared = (clip, changed)

    @abstractmethod
    def _prepare_clip(self, clip: str, exaggeration: float) -> None: ...

    def spoken_language(self, wanted: str) -> str:
        return wanted

    @abstractmethod
    def generate(self, text: str, settings: SpeechSettings) -> Samples:
        """The whole text as sound."""

    def stream(self, text: str, settings: SpeechSettings) -> Iterator[Samples]:
        """The text as pieces of sound; here one piece."""
        yield self.generate(text, settings)


class MultilingualModel(ChatterboxModel):
    """Chatterbox Multilingual, with V2 or V3 weights."""

    def __init__(self, model: Any) -> None:
        super().__init__(model)
        self.t3_version = "v2"  # what from_pretrained loads

    @classmethod
    def load(cls, device: str) -> MultilingualModel:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        try:
            model = ChatterboxMultilingualTTS.from_pretrained(
                device=pick_device(device)
            )
        except Exception as exc:  # download, CUDA or memory problems
            raise RuntimeError(f"Failed to initialize Chatterbox: {exc}") from exc
        return cls(model)

    def use_weights(self, version: str) -> None:
        """V2 or V3; when they cannot be loaded the current ones keep speaking."""
        if version not in T3_FILES or version == self.t3_version:
            return
        try:
            from huggingface_hub import hf_hub_download
            from safetensors.torch import load_file

            weights = load_file(hf_hub_download(T3_REPO, T3_FILES[version]))
            if "model" in weights:
                weights = weights["model"][0]
            self.model.t3.load_state_dict(weights)
            self.model.t3.to(self.model.device).eval()
        except Exception:
            logger.exception(
                "Chatterbox: could not load %s, keeping %s", version, self.t3_version
            )
            return
        self.t3_version = version
        logger.info("Chatterbox: Multilingual %s weights loaded", version.upper())

    def prepare(self, clip: str | None, exaggeration: float) -> None:
        super().prepare(clip, exaggeration)
        import torch
        from chatterbox.models.t3.modules.cond_enc import T3Cond

        # a prepared voice keeps the emotion strength it was made with
        voice = self.model.conds.t3
        if float(exaggeration) != float(voice.emotion_adv[0, 0, 0].item()):
            self.model.conds.t3 = T3Cond(
                speaker_emb=voice.speaker_emb,
                cond_prompt_speech_tokens=voice.cond_prompt_speech_tokens,
                emotion_adv=exaggeration * torch.ones(1, 1, 1),
            ).to(device=self.model.device)

    def _prepare_clip(self, clip: str, exaggeration: float) -> None:
        self.model.prepare_conditionals(clip, exaggeration=exaggeration)

    def generate(self, text: str, settings: SpeechSettings) -> Samples:
        wav = self.model.generate(
            text,
            language_id=settings.language,
            audio_prompt_path=None,
            exaggeration=settings.exaggeration,
            cfg_weight=CFG_WEIGHT,
            temperature=settings.temperature,
        )
        return trim_tail(_mono(wav), text)

    def stream(self, text: str, settings: SpeechSettings) -> Iterator[Samples]:
        """The text as pieces of sound, sent while the rest is still being made."""
        from openjarvis.speech.chatterbox_stream import stream_speech

        yield from stream_speech(self.model, text, settings)


class TurboModel(ChatterboxModel):
    """Chatterbox Turbo: 350M, English only, lighter, no emotion strength.

    It is fast enough to make a whole piece at once, so it does not stream.
    """

    @classmethod
    def load(cls, device: str) -> TurboModel:
        from chatterbox.tts_turbo import ChatterboxTurboTTS

        try:
            model = ChatterboxTurboTTS.from_pretrained(device=pick_device(device))
        except Exception as exc:  # download, CUDA or memory problems
            raise RuntimeError(f"Failed to initialize Chatterbox Turbo: {exc}") from exc
        logger.info("Chatterbox: Turbo loaded")
        return cls(model)

    def _prepare_clip(self, clip: str, exaggeration: float) -> None:
        # Turbo's loudness step returns float64, which its tokenizer rejects
        # (chatterbox-tts 0.1.7)
        self.model.prepare_conditionals(
            clip, exaggeration=exaggeration, norm_loudness=False
        )

    def spoken_language(self, wanted: str) -> str:
        return "en"

    def generate(self, text: str, settings: SpeechSettings) -> Samples:
        wav = self.model.generate(text, temperature=settings.temperature)
        return trim_tail(_mono(wav), text)
