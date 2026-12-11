"""faster-whisper on the GPU. Returns (text, language code)."""
import os
import site
from pathlib import Path

import numpy as np


def _cuda_dll_paths():
    """Windows: let CTranslate2 find cublas/cudnn DLLs from the pip nvidia/torch packages."""
    if os.name != "nt":
        return
    for sp in site.getsitepackages():
        for d in list(Path(sp, "nvidia").glob("*/bin")) + [Path(sp, "torch", "lib")]:
            if d.is_dir():
                os.add_dll_directory(str(d))
                os.environ["PATH"] = str(d) + os.pathsep + os.environ["PATH"]


class Whisper:
    def __init__(self, cfg):
        _cuda_dll_paths()
        from faster_whisper import WhisperModel
        self.model = WhisperModel(cfg["model"], device=cfg["device"], compute_type=cfg["compute_type"])
        self.language = cfg.get("language") or None
        self.transcribe(np.zeros(16000, dtype=np.float32))  # warm-up

    def transcribe(self, audio):
        segs, info = self.model.transcribe(audio, language=self.language, beam_size=1,
                                           condition_on_previous_text=False, vad_filter=False)
        text = " ".join(s.text.strip() for s in segs).strip()
        return text, (info.language or "en")
