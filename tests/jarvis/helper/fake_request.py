"""A stand-in for one HTTP request to the helper, shared by its tests."""

from __future__ import annotations

import io
import json

HUD = "http://localhost:5173"


class FakeRequest:
    """Just enough of BaseHTTPRequestHandler for the helper functions."""

    def __init__(self, path="/", host="127.0.0.1:8765", origin=None, referer=None):
        self.path = path
        self.headers = {"Host": host}
        if origin:
            self.headers["Origin"] = origin
        if referer:
            self.headers["Referer"] = referer
        self.wfile = io.BytesIO()
        self.code = None
        self.sent_headers = {}

    def send_response(self, code):
        self.code = code

    def send_header(self, k, v):
        self.sent_headers[k] = v

    def end_headers(self):
        pass

    def json(self):
        return json.loads(self.wfile.getvalue())
