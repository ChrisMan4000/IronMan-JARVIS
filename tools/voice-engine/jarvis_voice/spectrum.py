"""Loudness per frequency band, for the HUD's 3D spectrogram."""

from __future__ import annotations

import numpy as np

from .interfaces import Audio

# same range as frontend/public/hud-terrain.js
BANDS, LOWEST_HZ, HIGHEST_HZ = 256, 70.0, 9000.0
FFT = 4096


def spectrum(x: Audio, sr: int) -> list[int]:
    """dB per log-spaced band, same scale as the browser's AnalyserNode
    (Blackman window, 0 dB = full scale)."""
    mag = np.abs(np.fft.rfft(x * np.blackman(len(x)), FFT)) / len(x)
    steps = np.arange(BANDS + 1) / (BANDS - 1)
    edges = LOWEST_HZ * (HIGHEST_HZ / LOWEST_HZ) ** steps * FFT / sr  # in FFT bins
    top = len(mag) - 1
    out = np.interp(edges[:-1], np.arange(top + 1), mag, right=0.0)
    for i in np.flatnonzero(np.diff(edges) >= 1.2):  # wide band: its loudest bin
        if edges[i] <= top:
            out[i] = mag[int(edges[i]) : min(top, int(edges[i + 1])) + 1].max()
    return [int(v) for v in np.round(20 * np.log10(out + 1e-7))]
