"""Who may use the LAN gateway: the password, the signed login cookie and the lockout
after wrong passwords. Used by gateway.py; needs only the standard library.

The password is stored as a salted hash in auth.json in the gateway folder.
"""

from __future__ import annotations

import getpass
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
from pathlib import Path
from typing import TypedDict

logger = logging.getLogger(__name__)

SECONDS_PER_DAY = 24 * 60 * 60
SESSION_SECONDS = 30 * SECONDS_PER_DAY  # a login lasts 30 days
PBKDF2_ITERATIONS = 200000
MIN_PASSWORD = 8  # shortest password --set-password accepts
MAX_TRIES = 5  # wrong passwords in a row before a lockout
LOCKOUT_SECONDS = 300


def gateway_dir() -> Path:
    """Folder of the password, certificate and dashboard files."""
    folder = os.environ.get("JARVIS_GATEWAY_DIR")
    return Path(folder) if folder else Path.home() / ".openjarvis" / "gateway"


def auth_file() -> Path:
    return gateway_dir() / "auth.json"


class GatewayAuth(TypedDict):
    """auth.json: salt and hash of the password, secret that signs the cookies."""

    salt: str
    hash: str
    secret: str


# ------------------------------------------------------------------------- password
def _checked_auth(data: object) -> GatewayAuth:
    """ValueError unless all three values are there; an empty secret would let
    anybody sign a cookie."""

    def text(key: str) -> str:
        value = data.get(key) if isinstance(data, dict) else None
        if not isinstance(value, str) or not value:
            raise ValueError(f"{key} is missing")
        return value

    auth: GatewayAuth = {
        "salt": text("salt"),
        "hash": text("hash"),
        "secret": text("secret"),
    }
    for value in (auth["salt"], auth["secret"]):
        bytes.fromhex(value)  # raises ValueError when it is damaged
    return auth


def load_auth() -> GatewayAuth | None:
    """What set_password() saved; None (nobody can log in) without a usable file."""
    try:
        return _checked_auth(json.loads(auth_file().read_text(encoding="utf-8")))
    except FileNotFoundError:  # no password set yet
        return None
    except (OSError, ValueError) as ex:
        logger.warning("%s cannot be read, nobody can log in: %s", auth_file(), ex)
        return None


def hash_password(pw: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, PBKDF2_ITERATIONS)


def password_matches(auth: GatewayAuth, pw: str) -> bool:
    return hmac.compare_digest(
        hash_password(pw, bytes.fromhex(auth["salt"])).hex(), auth["hash"]
    )


def new_auth(pw: str) -> GatewayAuth:
    """Salt, password hash and a fresh cookie secret (so old logins stop working)."""
    salt = os.urandom(16)
    return {
        "salt": salt.hex(),
        "hash": hash_password(pw, salt).hex(),
        "secret": secrets.token_hex(32),
    }


def _write_atomic(path: Path, text: str) -> None:
    """Write fully to a .tmp file, then swap it in: never a half-written file."""
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def min_password_length() -> int:
    """JARVIS_GATEWAY_MIN_PASSWORD may lower the minimum on one machine (home LAN
    only, your own risk)."""
    raw = os.environ.get("JARVIS_GATEWAY_MIN_PASSWORD")
    if raw is None:
        return MIN_PASSWORD
    try:
        return max(1, int(raw))
    except ValueError:
        logger.warning("JARVIS_GATEWAY_MIN_PASSWORD is not a number, using the default")
        return MIN_PASSWORD


def set_password() -> int:
    shortest = min_password_length()
    p1 = getpass.getpass("New gateway password (at least %d characters): " % shortest)
    p2 = getpass.getpass("Repeat it: ")
    if p1 != p2:
        print("The two entries differ. Nothing saved.")
        return 1
    if len(p1) < shortest:
        print("Too short (minimum %d). Nothing saved." % shortest)
        return 1
    gateway_dir().mkdir(parents=True, exist_ok=True)
    _write_atomic(auth_file(), json.dumps(new_auth(p1)))
    print("Password saved. All old logins are now invalid.")
    return 0


# ------------------------------------------------------------------- session cookie
def sign(secret: str, expires: object) -> str:
    return hmac.new(
        bytes.fromhex(secret), str(expires).encode(), hashlib.sha256
    ).hexdigest()


def make_cookie(auth: GatewayAuth) -> str:
    """Cookie "<expiry>.<signature>": only valid until expiry, with this secret."""
    expires = int(time.time()) + SESSION_SECONDS
    return f"{expires}.{sign(auth['secret'], expires)}"


def cookie_valid(auth: GatewayAuth | None, cookie: str) -> bool:
    if not auth or "." not in cookie:
        return False
    expires, signature = cookie.split(".", 1)
    try:
        if int(expires) < time.time():
            return False
    except ValueError:
        return False
    return hmac.compare_digest(signature, sign(auth["secret"], expires))


# -------------------------------------------------------------------------- lockout
class LoginLockout:
    """Wrong passwords per address; MAX_TRIES in a row lock it for LOCKOUT_SECONDS.

    Only the gateway's one event loop uses it, so it needs no lock.
    """

    def __init__(self) -> None:
        self._tries: dict[str, int] = {}
        self._locked_until: dict[str, float] = {}

    def clear(self) -> None:
        self._tries.clear()
        self._locked_until.clear()

    def locked_out(self, ip: str) -> bool:
        return self._locked_until.get(ip, 0.0) > time.time()

    def record_failure(self, ip: str) -> None:
        tries = self._tries.get(ip, 0) + 1
        if tries >= MAX_TRIES:
            self._tries.pop(ip, None)
            self._locked_until[ip] = time.time() + LOCKOUT_SECONDS
        else:
            self._tries[ip] = tries

    def record_success(self, ip: str) -> None:
        self._tries.pop(ip, None)
        self._locked_until.pop(ip, None)
