"""The device addresses the user saved, and which addresses count as home network.

The device addresses (HUE_BRIDGE_IP, SONOS_IP) can be saved while Jarvis runs. A
running process does not see that change in its own environment, so the saved user
environment variables of Windows are read as well.
"""

from __future__ import annotations

import ipaddress
import os

try:  # Windows only: the user's saved environment variables
    import winreg
except ImportError:
    winreg = None


def user_env(name: str) -> str:
    """The variable from this process, else from the Windows user settings, else ""."""
    value = os.environ.get(name, "").strip()
    if value or winreg is None:
        return value
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            return str(winreg.QueryValueEx(key, name)[0]).strip()
    except OSError:  # not saved in the user settings either
        return ""


def is_private_ip(text: str) -> bool:
    """True for an IP address of the home network; False for anything else, also for
    a host name."""
    try:
        return ipaddress.ip_address(text).is_private
    except ValueError:
        return False
