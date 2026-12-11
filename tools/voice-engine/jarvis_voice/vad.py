"""Silero VAD. Needs 512-sample frames at 16 kHz (32 ms)."""
import numpy as np


class Silero:
    def __init__(self):
        import torch
        from silero_vad import load_silero_vad
        self.torch = torch
        self.model = load_silero_vad()

    def prob(self, frame):
        return float(self.model(self.torch.from_numpy(np.ascontiguousarray(frame)), 16000).item())

    def reset(self):
        self.model.reset_states()
