"""LM Studio (OpenAI-compatible) streaming client. Cancel = cancel the asyncio task; the HTTP stream closes."""
import json
import httpx


class LMStudio:
    def __init__(self, cfg):
        self.url = cfg["url"].rstrip("/")
        self.model = cfg.get("model") or ""
        self.temperature = cfg.get("temperature", 0.7)
        self.max_tokens = cfg.get("max_tokens", 400)
        self.no_think = cfg.get("no_think", True)
        self.client = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=5))

    async def resolve_model(self):
        if not self.model:
            r = await self.client.get(self.url + "/models")
            r.raise_for_status()
            ids = [m["id"] for m in r.json().get("data", []) if "embed" not in m["id"].lower()]
            if not ids:
                raise RuntimeError("LM Studio has no model loaded. Load Gemma 4 first.")
            self.model = ids[0]
        return self.model

    async def stream(self, messages):
        self.reasoning_chars = 0
        body = {"model": self.model, "messages": messages, "stream": True,
                "temperature": self.temperature, "max_tokens": self.max_tokens}
        if self.no_think:   # ask the server to skip thinking (ignored if unsupported)
            body["reasoning_effort"] = "none"
            body["chat_template_kwargs"] = {"enable_thinking": False}
        async with self.client.stream("POST", self.url + "/chat/completions", json=body) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    delta = json.loads(data)["choices"][0].get("delta", {})
                except (ValueError, KeyError, IndexError):
                    continue
                self.reasoning_chars += len(delta.get("reasoning_content") or delta.get("reasoning") or "")
                tok = delta.get("content")
                if tok:
                    yield tok
