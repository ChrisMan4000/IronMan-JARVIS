"""The voices the HUD offers: config.toml, the Qwen characters and your own clips.
A clip is ~/.openjarvis/voices/<name>.wav, its chosen name in <name>.json next to it."""

from __future__ import annotations

import io
import json
import os
import re
from pathlib import Path
from typing import Any, cast

import numpy as np
import soundfile as sf

from . import config
from .audio import MIC_SR, resample
from .config import Config, HudVoice, VoiceSpec
from .interfaces import Audio
from .logs import log

HOME_VOICES = Path.home() / ".openjarvis" / "voices"
REFS = config.ROOT / "voices" / "_refs.json"  # clip file name -> what it says
MAX_LABEL = 22
MIN_CLIP_S, MAX_CLIP_S = 3, 20
LEARN_S = 15  # this much of a clip is read by Whisper
KINDS = {"design": "Designed voice", "custom": "Character", "clone": "Your clone"}
SPEAKERS = {  # Qwen3-TTS CustomVoice built-in speakers
    "Ryan": "Dynamic male, strong rhythm (English)",
    "Aiden": "Character",
    "Vivian": "Bright young female (Chinese)",
    "Serena": "Warm gentle female (Chinese)",
    "Uncle_Fu": "Low mellow older male (Chinese)",
    "Dylan": "Clear young male (Beijing)",
    "Eric": "Husky lively male (Sichuan)",
    "Ono_Anna": "Playful female (Japanese)",
    "Sohee": "Warm emotional female (Korean)",
}
# strong words on purpose: mild ones ("Speak slowly and clearly.") change almost nothing
STYLES = {
    "neutral": "",
    "dramatic": "Speak in a very dramatic, theatrical, intense way with big emotion.",
    "calm": "Speak very calmly and slowly, soft and soothing.",
    "excited": ("Speak very excited and energetic, fast and loud, full of enthusiasm."),
    "whisper": "Whisper very softly, almost silent.",
    "angry": "Speak very angry, loud and sharp.",
    "sad": "Speak very sad, slow and quiet, close to tears.",
    "butler": "Speak like a dry, polished, ironic British butler.",
    "fast": "Speak very fast, rushed and brisk.",
    "slow": "Speak very slowly, with long pauses between words.",
}


class ClipError(ValueError):
    """An uploaded file that cannot become a voice; the text is for the user."""


def _read_for_change(path: Path) -> dict[str, Any]:
    """{} for a missing file. Raises OSError or ValueError when it is there but cannot
    be read: writing it back would lose what it holds."""
    try:
        data = json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} is damaged")
    return data


def _read_json(path: Path) -> dict[str, Any]:
    """{} for a missing or damaged file."""
    try:
        return _read_for_change(path)
    except (OSError, ValueError):
        return {}


def _write_text(path: Path, text: str) -> None:
    """Write fully to a .tmp file, then swap it in: never a half-written file."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, "utf-8")
    os.replace(tmp, path)


def _clip_voice(clip: Path, label: str, ref_text: str = "") -> HudVoice:
    return {
        "kind": "clone",
        "ref_audio": str(clip),
        "ref_text": ref_text,
        "label": label.upper()[:MAX_LABEL],
        "desc": "Clone of your clip " + clip.name,
        "aliases": [],
    }


def _character(speaker: str, desc: str) -> HudVoice:
    return {
        "kind": "custom",
        "speaker": speaker,
        "instruct": "",
        "label": speaker.upper().replace("_", " "),
        "desc": desc,
        "aliases": [],
    }


def all_voices(cfg: Config) -> dict[str, HudVoice]:
    voices: dict[str, HudVoice] = {}
    for name, spec in cfg["voices"].items():
        kind = spec["kind"]
        if kind == "clone" and not (config.ROOT / spec["ref_audio"]).exists():
            continue
        voice = cast(HudVoice, {**spec, "label": name.upper(), "desc": KINDS[kind]})
        voice.setdefault("aliases", [])
        voices[name] = voice
    configured = {v.get("speaker") for v in voices.values()}
    for speaker, desc in SPEAKERS.items():
        if speaker not in configured:
            voices["qwen_" + speaker.lower()] = _character(speaker, desc)
    ref_texts = _read_json(REFS)
    for clip in sorted(HOME_VOICES.glob("*.wav")):
        label = str(_read_json(clip.with_suffix(".json")).get("label") or clip.stem)
        text = ref_texts.get(clip.name, "")
        voices["clip_" + clip.stem] = _clip_voice(clip, label, text)
    return voices


def edit_clip(
    voices: dict[str, HudVoice],
    vid: str,
    action: str,
    label: str = "",
    current: str | None = None,
    home: Path | None = None,
) -> dict[str, Any]:
    """HUD voice manager: rename or delete one of YOUR clip voices.
    Built-in voices (config.toml, Qwen characters) are never changed."""
    voice = voices.get(vid)
    clip = Path(voice.get("ref_audio", "")) if voice else Path()
    own = vid.startswith("clip_") and clip.suffix.lower() == ".wav"
    if not voice or not own or clip.parent.resolve() != (home or HOME_VOICES).resolve():
        return {"ok": False, "msg": "only your own clip voices can be changed"}
    if action == "rename":
        return _rename_clip(voice, clip, label)
    if action == "delete":
        if vid == current:
            msg = "pick another voice first, this one is in use"
            return {"ok": False, "msg": msg}
        clip.unlink(missing_ok=True)
        clip.with_suffix(".json").unlink(missing_ok=True)
        # a later clip of the same name says something else
        _save_ref_text(clip.name, None)
        del voices[vid]
        return {"ok": True, "msg": "DELETED"}
    return {"ok": False, "msg": "unknown action"}


def _rename_clip(voice: HudVoice, clip: Path, label: str) -> dict[str, Any]:
    name = re.sub(r"[^A-Za-z0-9 _.-]+", "", label).strip()[:MAX_LABEL]
    if not name:
        return {"ok": False, "msg": "type a name first (letters, numbers)"}
    path = clip.with_suffix(".json")
    try:
        meta = _read_for_change(path) | {"label": name}
    except (OSError, ValueError) as ex:
        log(f"{path.name} not changed:", repr(ex))
        return {"ok": False, "msg": f"cannot read {path.name}, nothing changed"}
    _write_text(path, json.dumps(meta, indent=2) + "\n")
    voice["label"] = name.upper()
    return {"ok": True, "msg": "RENAMED: " + voice["label"]}


def _free_path(folder: Path, stem: str) -> Path:
    path, i = folder / f"{stem}.wav", 2
    while path.exists():
        path, i = folder / f"{stem}_{i}.wav", i + 1
    return path


def save_clip(data: bytes, name: str) -> tuple[str, HudVoice]:
    """Uploaded sound file -> mono wav (max 20 s) in the voices folder + its voice."""
    try:
        sound, sr = sf.read(io.BytesIO(data), dtype="float32")
    except Exception as ex:
        raise ClipError("cannot read this file - use .wav, .mp3, .flac or .ogg") from ex
    if sound.ndim > 1:
        sound = sound.mean(axis=1)
    sound = sound[: sr * MAX_CLIP_S]
    if len(sound) < sr * MIN_CLIP_S:
        raise ClipError("clip too short - need 3+ s (best 10-20 s)")
    peak = float(np.abs(sound).max())
    if peak > 0:
        sound = sound / peak * 0.9
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", Path(name).stem).strip("_")[:30] or "voice"
    HOME_VOICES.mkdir(parents=True, exist_ok=True)
    clip = _free_path(HOME_VOICES, stem)
    sf.write(str(clip), sound, sr)
    return "clip_" + clip.stem, _clip_voice(clip, clip.stem)


def clip_opening(voice: VoiceSpec) -> Audio:
    """The start of a clip as Whisper wants it (16 kHz mono)."""
    sound, sr = sf.read(voice["ref_audio"], dtype="float32")
    if sound.ndim > 1:
        sound = sound[:, 0]
    return resample(sound[: sr * LEARN_S], sr, MIC_SR)


def remember_ref_text(voice: VoiceSpec, text: str) -> None:
    """What the clip says (makes a better clone), kept for the next start."""
    voice["ref_text"] = text
    _save_ref_text(Path(voice["ref_audio"]).name, text)


def _save_ref_text(clip_name: str, text: str | None) -> None:
    """Keep the words of a clip; None forgets them."""
    try:
        texts = _read_for_change(REFS)
    except (OSError, ValueError) as ex:  # the voice works, its words are read again
        log(f"{REFS.name} not changed:", repr(ex))
        return
    if text is not None:
        texts[clip_name] = text
    elif texts.pop(clip_name, None) is None:
        return
    _write_text(REFS, json.dumps(texts, indent=1))
