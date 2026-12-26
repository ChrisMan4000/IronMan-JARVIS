"""emotion2vec+ large: hears the mood in the sound of a voice (any language), next to
Whisper on the same audio. Optional. Loads when the HUD switches READ MY MOOD on, frees
its GPU memory (about 0.9 GB) when it is switched off."""

from __future__ import annotations

import gc
import io
import logging
import threading
from typing import Any, Literal, TypedDict

import numpy as np

from .interfaces import Audio
from .logs import log

MODEL = "emotion2vec/emotion2vec_plus_large"  # about 2 GB, downloaded once
LABELS = (  # the model's own order
    "angry",
    "disgusted",
    "fearful",
    "happy",
    "neutral",
    "other",
    "sad",
    "surprised",
    "unknown",
)
SAMPLE_RATE = 16000
MIN_S = 0.8  # shorter clips are guesses
MAX_SAMPLES = SAMPLE_RATE * 20
MB = 1024 * 1024


MoodStatus = Literal["off", "loading", "ready", "error"]


class MoodReading(TypedDict):
    mood: str
    score: float


def decode(data: bytes) -> Audio:
    """Any audio file (webm from the browser, wav ...) -> 16 kHz mono float32, max 20 s.
    PyAV itself: faster-whisper's own decode_audio stops with an error on av 19."""
    import av

    parts: list[Any] = []
    with av.open(io.BytesIO(data), "r") as clip:
        resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
        samples = 0
        for frame in clip.decode(audio=0):
            for r in resampler.resample(frame):
                parts.append(r.to_ndarray().reshape(-1))
                samples += len(parts[-1])
            if samples >= MAX_SAMPLES:
                break
        parts += [r.to_ndarray().reshape(-1) for r in resampler.resample(None)]
    if not parts:
        return np.zeros(0, np.float32)
    return np.concatenate(parts).astype(np.float32) / np.float32(32768)


class Mood:
    def __init__(self, device: str = "cuda:0") -> None:
        self.device = device
        self.model: Any = None
        self.status: MoodStatus = "off"
        self.msg = ""  # the reason of "error"
        self.wanted = False  # set by the voice service, read by switch()
        self.mb = 0  # its graphics memory, for the services list
        self.lock = threading.Lock()

    def switch(self) -> None:
        """Load or free the model, as `wanted` says now.

        Blocking. Run it in the one thread that also loads
        the voices: while a voice loads, transformers sets torch's default number type
        to bfloat16 for the whole program, and this model would come out half and half
        ("same dtype" error)."""
        with self.lock:
            if self.wanted and self.model is None:
                self._switch_on()
            elif not self.wanted:
                self._switch_off()

    def _switch_on(self) -> None:
        self.status, self.msg = "loading", ""
        try:
            before = self._gpu_mb()
            self.model = self._load()
            self.mb = max(0, self._gpu_mb() - before)
            self.status = "ready"
        except ImportError:
            self.status = "error"
            self.msg = "funasr is not installed (run tools\\voice-engine\\install.ps1)"
        except Exception as ex:
            self.status, self.msg = "error", str(ex)[:200]

    def _switch_off(self) -> None:
        if self.model is not None:
            import torch

            self.model = None
            gc.collect()
            torch.cuda.empty_cache()
        self.status, self.msg, self.mb = "off", "", 0

    @staticmethod
    def _gpu_mb() -> int:
        import torch

        if not torch.cuda.is_available():
            return 0
        return round(torch.cuda.memory_allocated() / MB)

    def prepare(self) -> None:
        """The slow part without the GPU: imports, and the download the first time.
        switch() runs into the same error and reports it to the HUD."""
        try:
            self._files()
        except Exception as ex:
            log("mood model files:", repr(ex))

    def _files(self) -> str:
        import funasr  # noqa: F401
        from huggingface_hub import snapshot_download

        try:
            return snapshot_download(MODEL, local_files_only=True)
        except Exception:
            return snapshot_download(MODEL)

    def _load(self) -> Any:
        path = self._files()
        from funasr import AutoModel

        root = logging.getLogger()
        root_level = root.level
        root.setLevel(logging.WARNING)  # funasr logs one line per weight
        try:
            model = AutoModel(
                model=path,
                device=self.device,
                disable_update=True,
                disable_pbar=True,
                log_level="ERROR",
            )
            self._scores(model, np.zeros(SAMPLE_RATE * 2, np.float32))  # warm-up
        finally:
            root.setLevel(root_level)
        return model

    @staticmethod
    def _scores(model: Any, audio: Audio) -> list[float]:
        result = model.generate(
            audio, granularity="utterance", extract_embedding=False, disable_pbar=True
        )
        return result[0]["scores"]

    def read(self, audio: Audio, tail_s: float = 0.0) -> MoodReading | None:
        """16 kHz mono float32. tail_s = silence at the end, cut off first."""
        cut = int(max(0.0, tail_s) * SAMPLE_RATE)
        audio = audio[: len(audio) - cut] if cut else audio
        if len(audio) < MIN_S * SAMPLE_RATE:
            return None
        with self.lock:
            if self.model is None:
                return None
            recent = np.asarray(audio[-MAX_SAMPLES:], dtype=np.float32)
            scores = self._scores(self.model, recent)
        best = int(np.argmax(scores))
        return {"mood": LABELS[best], "score": round(float(scores[best]), 2)}
