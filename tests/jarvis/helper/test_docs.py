"""helper_docs: only documents of the ORACLE folder are found and served."""

from __future__ import annotations

import json
import os

import helper_docs
import pytest

from openjarvis.tools import rag_cache

from .fake_request import HUD, FakeRequest


@pytest.fixture
def oracle(tmp_path, monkeypatch):
    root = tmp_path / "ORACLE"
    (root / "climate").mkdir(parents=True)
    (root / "climate" / "IPCC Report 2026.pdf").write_bytes(b"%PDF")
    (root / "notes.html").write_text("<script>alert(1)</script>", encoding="utf-8")
    secret = tmp_path / "secret.txt"
    secret.write_text("private", encoding="utf-8")
    try:
        os.symlink(secret, root / "link.txt")
    except OSError:
        pass
    monkeypatch.setattr(helper_docs, "doc_root", lambda: str(root))
    helper_docs.doc_index.forget()
    return root


def test_find_doc(oracle):
    assert helper_docs.find_doc("ipcc report 2026.pdf").endswith("IPCC Report 2026.pdf")
    assert helper_docs.find_doc("IPCC").endswith(
        "IPCC Report 2026.pdf"
    )  # unique partial name
    assert helper_docs.find_doc("") is None
    assert helper_docs.find_doc("missing.pdf") is None


def test_find_doc_accepts_small_spelling_differences(oracle):
    # the model writes names slightly differently from the file on disk
    (oracle / "Kipppunkte_ausgel\u00f6st_werden_k\u00f6nnten_Q&A.pdf").write_bytes(
        b"%PDF"
    )
    helper_docs.doc_index.forget()
    for name in (
        "Kipppunkte_ausgelo\u0308st_werden_ko\u0308nnten_Q&A.pdf",  # split umlaut
        "Kipppunkte_ausgel\u00f6st_werden_k\u00f6nnten_Q&amp;A.pdf",
        "Kipppunkte_ausgel\u00f6st_werden_k\u00f6nten_Q&A.pdf",  # a letter missing
    ):
        assert helper_docs.find_doc(name), name
    assert helper_docs.find_doc("IPCC  Report 2026.pdf")
    assert helper_docs.find_doc("IPCC Report 2025.pdf") is None  # another year


def test_doc_root(tmp_path, monkeypatch):
    cfg = tmp_path / "rag.json"
    monkeypatch.setattr(rag_cache, "PLUGIN_SETTINGS", cfg)
    monkeypatch.delenv("JARVIS_DOC_ROOT", raising=False)
    default = os.path.join(os.path.expanduser("~"), "Documents", "ORACLE")
    assert helper_docs.doc_root() == default  # no settings file
    cfg.write_text("broken", encoding="utf-8")
    assert helper_docs.doc_root() == default
    cfg.write_text('{"documentsDirectory": "D:/Library"}', encoding="utf-8-sig")
    assert helper_docs.doc_root() == "D:/Library"
    monkeypatch.setenv("JARVIS_DOC_ROOT", "E:/Docs")
    assert helper_docs.doc_root() == "E:/Docs"


def test_links_out_of_the_folder_are_not_served(oracle):
    if not (oracle / "link.txt").is_symlink():
        pytest.skip("symlinks not available")
    assert helper_docs.find_doc("link.txt") is None


def test_script_files_are_sent_as_plain_text(oracle):
    h = FakeRequest("/doc?f=notes.html")
    helper_docs.serve_doc(h)
    assert (
        h.code == 200 and h.sent_headers["Content-Type"] == "text/plain; charset=utf-8"
    )


def test_another_folder_in_the_settings_is_used_at_once(oracle, tmp_path, monkeypatch):
    settings = tmp_path / "rag.json"
    monkeypatch.undo()
    monkeypatch.delenv("JARVIS_DOC_ROOT", raising=False)
    monkeypatch.setattr(rag_cache, "PLUGIN_SETTINGS", settings)
    settings.write_text(json.dumps({"documentsDirectory": str(oracle)}))
    assert helper_docs.find_doc("notes.html")
    other = tmp_path / "Library"
    other.mkdir()
    (other / "atlas.pdf").write_bytes(b"%PDF")
    settings.write_text(json.dumps({"documentsDirectory": str(other)}))
    assert helper_docs.find_doc("atlas.pdf") == str(other / "atlas.pdf")
    assert helper_docs.find_doc("notes.html") is None


def test_count_route(monkeypatch):
    texts = [("a.pdf", "Ice melts"), ("b.pdf", "ice age"), ("b.pdf", "Ice"), ("c", "x")]
    passages = [{"text": t, "file": f, "path": "", "chunk": 0} for f, t in texts]
    monkeypatch.setattr(rag_cache, "load_passages", lambda _every: passages)
    h = FakeRequest("/count?w=ICE", origin=HUD)
    helper_docs.serve_count(h)
    assert h.json() == {
        "word": "ICE",
        "documents": 2,
        "passages": 3,
        "top": [{"f": "b.pdf", "n": 2}, {"f": "a.pdf", "n": 1}],
    }
    empty = FakeRequest("/count?w=%20", origin=HUD)
    helper_docs.serve_count(empty)
    assert empty.json() == {"error": "no word"}


def test_only_the_hud_learns_which_documents_exist(oracle):
    known = FakeRequest("/docexists?f=notes.html", origin=HUD)
    helper_docs.serve_docexists(known)
    assert known.json() == {"exists": True}
    for route in (helper_docs.serve_docexists, helper_docs.serve_count):
        h = FakeRequest("/x?f=notes.html&w=ice", origin="https://evil.example")
        route(h)
        assert h.code == 403 and h.json()["ok"] is False
