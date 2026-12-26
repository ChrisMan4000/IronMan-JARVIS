r"""Download the Whisper speech model with a VISIBLE progress bar.

Usage: python tools\whisper_fetch.py [size]
Without a size it reads [speech] model from %USERPROFILE%\.openjarvis\config.toml.
Does nothing when the model is already in %USERPROFILE%\.openjarvis\whisper\<size>
(the plain folder the voice engine uses on Windows). Never fails the caller: the exit
code is always 0.
Why: the server would download the model on its first start without any output, which
takes minutes and looks like a crash.
"""

from __future__ import annotations

import sys
from pathlib import Path

import tomllib

JARVIS_DIR = Path.home() / ".openjarvis"
SIZES = {
    "tiny",
    "tiny.en",
    "base",
    "base.en",
    "small",
    "small.en",
    "medium",
    "medium.en",
    "large-v3",
}
FILES = [
    "config.json",
    "preprocessor_config.json",
    "model.bin",
    "tokenizer.json",
    "vocabulary.*",
]


def configured_size() -> str:
    """The Whisper size in config.toml; "" when Jarvis does not use faster-whisper."""
    config = JARVIS_DIR / "config.toml"
    try:
        speech = tomllib.loads(config.read_text(encoding="utf-8-sig")).get("speech", {})
        if speech.get("backend", "faster-whisper") != "faster-whisper":
            return ""
        return str(speech.get("model", ""))
    except FileNotFoundError:  # Jarvis is not set up yet
        return ""
    except (OSError, ValueError, AttributeError) as exc:
        print(f"Cannot read the speech model from {config}: {exc}", flush=True)
        return ""


def fetch(size: str) -> None:
    """Download one model unless it is there. The server tries again on first use, so a
    failure is only reported."""
    folder = JARVIS_DIR / "whisper" / size
    if (folder / "model.bin").is_file():
        return
    print(
        f"Downloading the speech recognition model (Whisper {size}). This runs once;"
        " the bar below shows the progress.",
        flush=True,
    )
    try:
        # Here and not at the top: a missing package must not fail the caller.
        from huggingface_hub import snapshot_download

        folder.mkdir(parents=True, exist_ok=True)
        snapshot_download(
            f"Systran/faster-whisper-{size}",
            local_dir=str(folder),
            allow_patterns=FILES,
        )
    except Exception as exc:
        print(
            f"Speech model download failed ({exc}). Jarvis tries again when it starts.",
            flush=True,
        )
        return
    if (folder / "model.bin").is_file():
        print("Speech model ready.", flush=True)
    else:
        print("Speech model incomplete; Jarvis tries again when it starts.", flush=True)


def main(argv: list[str]) -> None:
    size = argv[1].strip() if len(argv) > 1 else configured_size()
    if size in SIZES:
        fetch(size)


if __name__ == "__main__":
    main(sys.argv)
