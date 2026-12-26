"""Where Jarvis keeps its own files: the ``.openjarvis`` folder in the user's home.

Tokens, settings, logs and the saved voice clips all live there. Modules of the
openjarvis package ask this one for the path, as do scripts that import the package.
Scripts that must run without it (gateway, whisper_fetch, voice engine) name the
folder themselves.
"""

from __future__ import annotations

import os
from pathlib import Path

JARVIS_DIR = Path(os.path.expanduser("~")) / ".openjarvis"


def path(*parts: str) -> Path:
    """A file or folder inside the Jarvis folder, e.g. path("voices", "a.wav")."""
    return JARVIS_DIR.joinpath(*parts)


def write_text_atomic(file: str | os.PathLike[str], text: str) -> None:
    """Write fully to a .tmp file, then swap it in: a reader never sees half a file,
    and a failed write keeps the old one."""
    file = Path(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(file.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, file)
