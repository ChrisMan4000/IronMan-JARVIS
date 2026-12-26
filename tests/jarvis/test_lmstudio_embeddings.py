"""LM Studio embedding client and the memory embedder on top of it."""

from __future__ import annotations

import io
import json

import pytest

np = pytest.importorskip("numpy")

from openjarvis.tools import lmstudio_embeddings as lm  # noqa: E402
from openjarvis.tools.storage.sqlite_dense import LMStudioEmbedder  # noqa: E402


@pytest.fixture
def server(monkeypatch):
    """Answers every text with [its length, 0], rows in reverse order."""
    requests = []

    def fake_urlopen(req, timeout):
        body = json.loads(req.data)
        requests.append((req.full_url, body, timeout))
        rows = [
            {"index": i, "embedding": [float(len(text)), 0.0]}
            for i, text in enumerate(body["input"])
        ]
        return io.BytesIO(json.dumps({"data": rows[::-1]}).encode())

    monkeypatch.setattr(lm.urllib.request, "urlopen", fake_urlopen)
    return requests


def test_embed_batch_keeps_the_order_of_the_texts(server):
    assert lm.embed_batch(["a", "bbb", "cc"], timeout=5) == [
        [1.0, 0.0],
        [3.0, 0.0],
        [2.0, 0.0],
    ]
    body = {"model": lm.EMBED_MODEL, "input": ["a", "bbb", "cc"]}
    assert server == [(lm.EMBED_URL, body, 5)]


def test_embed_query_is_normalized(server):
    assert lm.embed_query("four").tolist() == [1.0, 0.0]


def test_embedder_sends_batches_and_normalizes(server):
    embedder = LMStudioEmbedder()
    count = LMStudioEmbedder.BATCH_SIZE + 1
    vectors = embedder.embed(["text"] * (count - 1) + [""])
    assert [len(body["input"]) for _url, body, _t in server] == [count - 1, 1]
    assert vectors.shape == (count, 2)
    assert vectors[0].tolist() == [1.0, 0.0]
    assert vectors[-1].tolist() == [0.0, 0.0]  # a zero vector stays zero, no NaN


def test_embedder_asks_for_its_size_once(server):
    embedder = LMStudioEmbedder()
    assert embedder.dim() == embedder.dim() == 2
    assert embedder.embed([]).shape == (0, 2)
    assert len(server) == 1
