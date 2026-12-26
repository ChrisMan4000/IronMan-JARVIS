"""rag_cache: rebuild, loading, counting and semantic search."""

from __future__ import annotations

import json
import os

import pytest

from openjarvis.tools import rag_cache

pytest.importorskip("numpy")


def test_refresh_builds_once_and_rebuilds_on_change(library):
    assert rag_cache.refresh(verbose=False) == 1
    assert sorted(os.listdir(rag_cache.OUT)) == [
        "shard_000.jsonl",
        "shard_000.npy",
        "shard_000.sig.json",
    ]
    assert rag_cache.refresh(verbose=False) == 0  # unchanged: nothing to do
    index = library / "index.json"
    index.write_text(index.read_text(encoding="utf-8") + " ", encoding="utf-8")
    assert rag_cache.refresh(verbose=False) == 1


def test_broken_shard_is_skipped_and_retried(library, capsys):
    (library / "index.json").write_text("{not json", encoding="utf-8")
    assert rag_cache.refresh(verbose=True) == 0
    assert "skipped (will retry)" in capsys.readouterr().out


def test_load_index_decodes_passages(library):
    vectors, passages = rag_cache.load_index()
    assert vectors.shape == (3, 3)
    assert passages[0] == {
        "text": "Sea levels rise as the climate warms.",
        "file": "Climate report.pdf",
        "path": "C:/docs/Climate report.pdf",
        "chunk": 0,
    }
    assert rag_cache.load_passages() == passages


def test_count_documents_needs_every_word(library):
    assert rag_cache.count_documents(["CLIMATE"]) == (1, {"Climate report.pdf": 1})
    assert rag_cache.count_documents(["the"]) == (
        2,
        {"Climate report.pdf": 1, "Cookbook.pdf": 1},
    )
    assert rag_cache.count_documents(["bread", "climate"]) == (0, {})
    assert rag_cache.count_documents([]) == (0, {})


def test_parallel_count_never_sees_half_built_texts():
    """A second count that starts while the first one lower-cases the passages."""
    seen = []

    class SlowText(str):
        def lower(self):
            if not seen:
                seen.append(None)  # the nested count lower-cases this text again
                seen.append(rag_cache.count_documents(["ice"], pool))
            return str.lower(self)

    pool = [{"text": SlowText("Ice"), "file": "a.pdf", "path": "", "chunk": 0}]
    assert rag_cache.count_documents(["ice"], pool) == (1, {"a.pdf": 1})
    assert seen[1] == (1, {"a.pdf": 1})


def test_loading_picks_up_a_changed_shard_after_a_refresh(library):
    rag_cache.load_index(refresh_every=float("inf"))
    items = json.loads((library / "index.json").read_text(encoding="utf-8"))["items"]
    (library / "index.json").write_text(json.dumps({"items": items[:1]}))
    assert len(rag_cache.load_passages(refresh_every=float("inf"))) == 0
    assert len(rag_cache.load_passages(refresh_every=-1)) == 1


def test_top_documents_most_matches_first():
    files = {"a.pdf": 1, "b.pdf": 5, "c.pdf": 3}
    assert rag_cache.top_documents(files, 2) == [("b.pdf", 5), ("c.pdf", 3)]


def test_search_orders_by_meaning_and_drops_weak_hits(library):
    hits = rag_cache.search("sea level", k=3, min_score=0.5)
    assert [(round(s, 1), p["chunk"], p["file"]) for s, p in hits] == [
        (1.0, 0, "Climate report.pdf"),
        (0.8, 1, "Climate report.pdf"),
    ]


def test_search_without_any_cached_passage_says_so(empty_library):
    with pytest.raises(FileNotFoundError):
        rag_cache.search("anything")


def test_the_index_folder_is_the_one_chosen_in_the_setup(tmp_path, monkeypatch):
    settings = tmp_path / "big-rag-tools-config.json"
    monkeypatch.setattr(rag_cache, "PLUGIN_SETTINGS", settings)
    assert rag_cache.index_folder() == rag_cache.DEFAULT_INDEX  # no plugin
    for broken in ("{half", "[]", '{"vectorStoreDirectory": 5}'):
        settings.write_text(broken)
        assert rag_cache.index_folder() == rag_cache.DEFAULT_INDEX
    chosen = tmp_path / "my index"
    settings.write_text(json.dumps({"vectorStoreDirectory": str(chosen)}))
    assert rag_cache.index_folder() == rag_cache.DEFAULT_INDEX  # folder is gone
    chosen.mkdir()
    assert rag_cache.index_folder() == str(chosen)


def test_a_damaged_signature_only_means_one_more_rebuild(library):
    assert rag_cache.refresh(verbose=False) == 1
    with open(os.path.join(rag_cache.OUT, "shard_000.sig.json"), "w") as f:
        f.write("[1")
    assert rag_cache.refresh(verbose=False) == 1
    assert rag_cache.refresh(verbose=False) == 0
