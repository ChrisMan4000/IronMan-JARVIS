"""Silero VAD. Needs 512-sample frames at 16 kHz (32 ms)."""

from __future__ import annotations

import numpy as np

from .interfaces import Audio

SAMPLE_RATE = 16000


class Silero:
    def __init__(self) -> None:
        import torch
        from silero_vad import load_silero_vad

        self.torch = torch
        self.model = load_silero_vad()

    def prob(self, frame: Audio) -> float:
        samples = self.torch.from_numpy(np.ascontiguousarray(frame))
        return float(self.model(samples, SAMPLE_RATE).item())
