r"""Download the Whisper speech model with a VISIBLE progress bar.

Usage: python tools\whisper_fetch.py [size]
Without a size it reads [speech] model from %USERPROFILE%\.openjarvis\config.toml.
Does nothing when the model is already in %USERPROFILE%\.openjarvis\whisper\<size>
(the plain folder the voice engine uses on Windows). Never fails the caller: exit code 0.
Why: the server used to download the model silently on its first start (about 3 minutes,
no output), and users thought it had crashed (Surface test, 2026-12-06).
"""
import sys
from pathlib import Path

SIZES = {"tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en", "large-v3"}
FILES = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"]


def wanted_size() -> str:
    if len(sys.argv) > 1:
        return sys.argv[1].strip()
    cfg = Path.home() / ".openjarvis" / "config.toml"
    try:
        import tomllib

        speech = tomllib.loads(cfg.read_text(encoding="utf-8-sig")).get("speech", {})
        if speech.get("backend", "faster-whisper") != "faster-whisper":
            return ""
        return str(speech.get("model", ""))
    except Exception:
        return ""


def main() -> int:
    size = wanted_size()
    if size not in SIZES:
        return 0
    dst = Path.home() / ".openjarvis" / "whisper" / size
    if (dst / "model.bin").is_file():
        return 0
    print(f"Downloading the speech recognition model (Whisper {size}). This runs once; the bar below shows the progress.", flush=True)
    try:
        from huggingface_hub import snapshot_download

        dst.mkdir(parents=True, exist_ok=True)
        snapshot_download(f"Systran/faster-whisper-{size}", local_dir=str(dst), allow_patterns=FILES)
    except Exception as exc:  # the server tries again on first use
        print(f"Speech model download failed ({exc}). Jarvis tries again when it starts.", flush=True)
        return 0
    ok = (dst / "model.bin").is_file()
    print("Speech model ready." if ok else "Speech model incomplete; Jarvis tries again when it starts.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
