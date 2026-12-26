"""The oracle_search tool: its replies and what it does when something is missing."""

from __future__ import annotations

import urllib.error

import pytest

from openjarvis.tools import oracle_search, rag_cache

pytest.importorskip("numpy")


def test_tool_semantic_mode_marks_text_untrusted(library):
    r = oracle_search.OracleSearchTool().execute(query="sea level", limit=2)
    assert r.success
    assert r.content.startswith(
        "Passages from the ORACLE library:\n\n"
        "[1] Climate report.pdf (chunk 0, relevance 1.00)"
    )
    assert r.content.endswith(oracle_search.UNTRUSTED_NOTE)


def test_tool_keyword_mode_only_counts(library):
    r = oracle_search.OracleSearchTool().execute(query="climate", mode="keyword")
    assert r.content == (
        "Keyword search for 'climate': 1 documents and 1 passages contain it.\n"
        "Top documents:\nClimate report.pdf (1 passages)"
    )


@pytest.mark.parametrize(
    "error", [urllib.error.URLError("connection refused"), TimeoutError("timed out")]
)
def test_tool_explains_missing_embedding_model(library, monkeypatch, error):
    def offline(text, timeout=60.0):
        raise error

    monkeypatch.setattr(rag_cache, "embed_query", offline)
    r = oracle_search.OracleSearchTool().execute(query="sea level")
    assert not r.success and "Is LM Studio running" in r.content


@pytest.mark.parametrize("raw, limit", [(None, 4), ("x", 4), (0, 1), (99, 8), ("3", 3)])
def test_limit_is_clamped(raw, limit):
    assert oracle_search._limit(raw) == limit


def test_tool_needs_a_query():
    assert (
        oracle_search.OracleSearchTool().execute(query="  ").content
        == "No query provided."
    )


@pytest.mark.parametrize("mode", ["semantic", "keyword"])
def test_tool_explains_a_missing_cache(empty_library, mode):
    r = oracle_search.OracleSearchTool().execute(query="climate", mode=mode)
    assert not r.success and "tools\\ragcache.py" in r.content
