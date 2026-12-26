"""Documents of the ORACLE library for the HUD: /doc, /docexists and /count.

Only files inside the ORACLE folder are ever served (links are resolved first), and
file types that could run scripts in the browser are sent as plain text.
"""

from __future__ import annotations

import difflib
import html
import mimetypes
import os
import re
import threading
import time
import unicodedata
from typing import TypedDict

from helper_http import Handler, need_trusted, query, send

from openjarvis.tools import rag_cache

SAME_NAME = 0.95  # how alike a misspelled name must be to count as the same file
DOC_MAP_REFRESH = 600  # seconds between re-reads of the folder
COUNT_REFRESH = 600  # seconds between checks for a changed document index
ACTIVE_TYPES = {
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/xml",
    "application/xml",
    "application/javascript",
    "text/javascript",
}


def doc_root() -> str:
    """The documents folder: JARVIS_DOC_ROOT, else the folder the search index was
    made from (Big RAG settings), else Documents\\ORACLE."""
    return (
        os.environ.get("JARVIS_DOC_ROOT")
        or rag_cache.plugin_folder("documentsDirectory")
        or os.path.join(os.path.expanduser("~"), "Documents", "ORACLE")
    )


def _key(name: str) -> str:
    """A file name for comparing: lower case, one form of umlauts and spaces."""
    text = unicodedata.normalize("NFC", html.unescape(name))
    return " ".join(text.lower().split())


def _misspelled(name: str, names: dict[str, str]) -> str | None:
    """The one file a slightly misspelled name means, or None. The digits must be
    the same: another year or part number is another document."""
    digits = re.findall(r"\d+", name)
    near = difflib.get_close_matches(name, names, n=2, cutoff=SAME_NAME)
    near = [k for k in near if re.findall(r"\d+", k) == digits]
    return names[near[0]] if len(near) == 1 else None


class DocIndex:
    """Comparable file name -> full path of every ORACLE file (one walk at a time,
    readers get a finished map). Read again after DOC_MAP_REFRESH seconds, or at once
    when another documents folder was chosen in the Big RAG settings."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._read_at = 0.0
        self._folder = ""
        self._names: dict[str, str] = {}

    def forget(self) -> None:
        """Walk the folder again on the next lookup."""
        with self._lock:
            self._read_at = 0.0

    def names(self) -> dict[str, str]:
        folder = doc_root()
        with self._lock:
            old = time.time() - self._read_at > DOC_MAP_REFRESH
            if old or folder != self._folder:
                names: dict[str, str] = {}
                for root, _dirs, files in os.walk(folder):
                    for f in files:
                        names.setdefault(_key(f), os.path.join(root, f))
                self._names, self._folder = names, folder
                self._read_at = time.time()
            return self._names


doc_index = DocIndex()


def inside_root(path: str) -> bool:
    """True only when the real path (links resolved) is inside the ORACLE folder."""
    try:
        root = os.path.normcase(os.path.realpath(doc_root()))
        p = os.path.normcase(os.path.realpath(path))
        return os.path.commonpath([root, p]) == root
    except ValueError:  # different drives on Windows
        return False


def find_doc(name: str | None) -> str | None:
    """Full path of a document by file name (exact, else unique partial, else
    slightly misspelled), or None."""
    name = _key(name or "")
    if not name:
        return None
    names = doc_index.names()
    path = names.get(name)
    if not path:
        hits = [p for k, p in names.items() if name in k or k in name]
        path = hits[0] if len(hits) == 1 else None
        if not hits:
            path = _misspelled(name, names)
    return path if path and inside_root(path) else None


def safe_content_type(path: str) -> str:
    ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
    return "text/plain; charset=utf-8" if ctype.split(";")[0] in ACTIVE_TYPES else ctype


def serve_docexists(h: Handler) -> None:
    """/docexists?f=<file> -> {"exists": true/false} (HUD only)"""
    if not need_trusted(h):
        return
    send(h, 200, {"exists": bool(find_doc(query(h).get("f", "")))})


def serve_doc(h: Handler) -> None:
    """/doc?f=<file> -> the document itself (only from inside the ORACLE folder)."""
    path = find_doc(query(h).get("f", ""))
    if not path:
        return send(h, 404, b"not found", "text/plain")
    with open(path, "rb") as fh:
        data = fh.read()
    fname = os.path.basename(path).encode("ascii", "replace").decode().replace('"', "'")
    send(
        h,
        200,
        data,
        safe_content_type(path),
        {"Content-Disposition": 'inline; filename="%s"' % fname},
    )


class TopDocument(TypedDict):
    f: str  # file name
    n: int  # its passages with the word


class WordCount(TypedDict):
    word: str
    documents: int
    passages: int
    top: list[TopDocument]


def count_word(word: str) -> WordCount:
    """How many documents / passages contain the word, plus the top 15 documents."""
    passages, files = rag_cache.count_documents(
        [word], rag_cache.load_passages(COUNT_REFRESH)
    )
    return {
        "word": word,
        "documents": len(files),
        "passages": passages,
        "top": [{"f": f, "n": c} for f, c in rag_cache.top_documents(files)],
    }


def serve_count(h: Handler) -> None:
    """/count?w=<word> -> JSON with the counts (HUD only)."""
    if not need_trusted(h):
        return
    w = query(h).get("w", "").strip()[:60]
    send(h, 200, count_word(w) if w else {"error": "no word"})
