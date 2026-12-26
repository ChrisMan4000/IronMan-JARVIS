"""faster-whisper on the GPU. Returns (text, language code)."""

from __future__ import annotations

import os
import site
import sys
from pathlib import Path

import numpy as np

from .config import SttConfig
from .interfaces import Audio


def _add_cuda_dll_folders() -> None:
    """Windows: let CTranslate2 find cublas/cudnn from the pip nvidia/torch packages."""
    if sys.platform != "win32":
        return
    for packages in site.getsitepackages():
        folders = [*Path(packages, "nvidia").glob("*/bin"), Path(packages, "torch/lib")]
        for folder in folders:
            if folder.is_dir():
                os.add_dll_directory(str(folder))
                os.environ["PATH"] = str(folder) + os.pathsep + os.environ["PATH"]


class Whisper:
    def __init__(self, cfg: SttConfig) -> None:
        _add_cuda_dll_folders()
        from faster_whisper import WhisperModel

        self.model = WhisperModel(
            cfg["model"], device=cfg["device"], compute_type=cfg["compute_type"]
        )
        self.language = cfg.get("language") or None
        self.transcribe(np.zeros(16000, dtype=np.float32))  # warm-up

    def transcribe(self, audio: Audio) -> tuple[str, str]:
        segments, info = self.model.transcribe(
            audio,
            language=self.language,
            beam_size=1,
            condition_on_previous_text=False,
            vad_filter=False,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        return text, (info.language or "en")
