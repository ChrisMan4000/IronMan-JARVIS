"""The client for LM Studio's embedding model: texts in, meaning vectors out.

The document search (rag_cache) and the memory store (storage/sqlite_dense) both use
it, so the address and the model name are set only here.
"""

from __future__ import annotations

import json
import urllib.request

try:  # needed for embed_query only; embed_batch works with plain lists
    import numpy as np
except ImportError:
    np = None

EMBED_URL = "http://localhost:1234/v1/embeddings"  # LM Studio
EMBED_MODEL = "text-embedding-nomic-embed-text-v1.5"


def embed_batch(texts: list[str], timeout: float = 60.0) -> list[list[float]]:
    """Raw vectors for several texts, in the order of the texts."""
    body = json.dumps({"model": EMBED_MODEL, "input": texts}).encode()
    req = urllib.request.Request(
        EMBED_URL, data=body, headers={"Content-Type": "application/json"}
    )
    # Fixed http://localhost URL: no user-controlled scheme reaches urlopen.
    with urllib.request.urlopen(req, timeout=timeout) as r:  # nosec B310
        data = json.load(r)["data"]
    return [row["embedding"] for row in sorted(data, key=lambda d: d.get("index", 0))]


def embed_query(text: str, timeout: float = 60.0) -> np.ndarray:
    """One text as a normalized vector."""
    if np is None:
        raise RuntimeError("numpy is needed for embeddings")
    vector = np.array(embed_batch([text], timeout)[0], dtype=np.float32)
    return vector / np.linalg.norm(vector)
