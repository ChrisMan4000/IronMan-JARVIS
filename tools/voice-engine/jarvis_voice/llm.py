"""LM Studio (OpenAI-compatible) streaming client.
Cancel = cancel the asyncio task; the HTTP stream closes."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx

from .config import LlmConfig


class LMStudio:
    def __init__(
        self, cfg: LlmConfig, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.url = cfg["url"].rstrip("/")
        self.model = cfg.get("model") or ""
        self.temperature = cfg.get("temperature", 0.7)
        self.max_tokens = cfg.get("max_tokens", 400)
        self.no_think = cfg.get("no_think", True)
        self.reasoning_chars = 0  # how much the model thought in the last answer
        self.client = httpx.AsyncClient(
            timeout=httpx.Timeout(120, connect=5), transport=transport
        )

    async def resolve_model(self) -> str:
        """The configured model, else the first chat model LM Studio offers."""
        if not self.model:
            r = await self.client.get(self.url + "/models")
            r.raise_for_status()
            ids = [m["id"] for m in r.json().get("data", [])]
            chat_ids = [i for i in ids if "embed" not in i.lower()]
            if not chat_ids:
                raise RuntimeError("LM Studio has no model loaded. Load Gemma 4 first.")
            self.model = chat_ids[0]
        return self.model

    async def stream(self, messages: list[dict[str, str]]) -> AsyncIterator[str]:
        self.reasoning_chars = 0
        body: dict[str, object] = {
            "model": self.model,
            "messages": messages,
            "stream": True,
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
        }
        if self.no_think:  # ask the server to skip thinking (ignored if unsupported)
            body["reasoning_effort"] = "none"
            body["chat_template_kwargs"] = {"enable_thinking": False}
        url = self.url + "/chat/completions"
        async with self.client.stream("POST", url, json=body) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                token = self._token(data)
                if token:
                    yield token

    def _token(self, data: str) -> str:
        """Text of one stream event; "" for events without text."""
        try:
            event = json.loads(data)
        except ValueError:
            return ""
        if event.get("error"):  # e.g. the prompt does not fit the context
            raise RuntimeError(f"LM Studio: {event['error']}")
        choices = event.get("choices")
        if not choices:
            return ""
        delta = choices[0].get("delta") or {}
        thought = delta.get("reasoning_content") or delta.get("reasoning") or ""
        self.reasoning_chars += len(thought)
        return delta.get("content") or ""
