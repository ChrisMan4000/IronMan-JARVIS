"""Hardware numbers of the HUD: CPU, RAM, network, GPU and fans.

Started by helper_stats; a source that does not answer gives no value (None).
"""

from __future__ import annotations

import ctypes
import json
import logging
import re
import subprocess  # nosec B404 - fixed programs only (netstat, nvidia-smi) by full path
import time
import urllib.request
from ctypes import wintypes
from typing import Any

from helper_live import Fan, Gpu, NetSpeed, Ram, live
from helper_runtime import program

logger = logging.getLogger(__name__)

BITS_PER_MEGABIT = 1e6
LINK_MBPS = 250  # your DSL line speed (250 Mbps)
FANS_URL = "http://127.0.0.1:8085/data.json"  # LibreHardwareMonitor (read-only)
GPU_QUERY = (
    "name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,fan.speed"
)


# -------------------------------------------------------------- CPU / network / GPU
class FileTime(ctypes.Structure):
    """Windows FILETIME: a 64-bit count of 100 ns ticks split in two halves."""

    _fields_ = [("lo", wintypes.DWORD), ("hi", wintypes.DWORD)]

    def ticks(self) -> int:
        return (self.hi << 32) | self.lo


def cpu_times() -> tuple[int, int]:
    """(idle, total) CPU time from Windows."""
    idle, kernel, user = FileTime(), FileTime(), FileTime()
    ctypes.windll.kernel32.GetSystemTimes(
        ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
    )
    return idle.ticks(), kernel.ticks() + user.ticks()


class MemStatus(ctypes.Structure):
    """Windows MEMORYSTATUSEX."""

    _fields_ = [
        ("length", wintypes.DWORD),
        ("load", wintypes.DWORD),
        ("total_phys", ctypes.c_ulonglong),
        ("avail_phys", ctypes.c_ulonglong),
        ("total_page", ctypes.c_ulonglong),
        ("avail_page", ctypes.c_ulonglong),
        ("total_virt", ctypes.c_ulonglong),
        ("avail_virt", ctypes.c_ulonglong),
        ("avail_ext", ctypes.c_ulonglong),
    ]


def read_ram() -> Ram | None:
    """System RAM in MiB: {used, total}."""
    try:
        s = MemStatus()
        s.length = ctypes.sizeof(s)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(s))
        mib = 1024 * 1024
        return {
            "used": round((s.total_phys - s.avail_phys) / mib),
            "total": round(s.total_phys / mib),
        }
    except (OSError, AttributeError):
        return None


def net_bytes() -> tuple[int, int] | None:
    """(received, sent) bytes since boot, read from 'netstat -e'."""
    out = subprocess.check_output(  # nosec B603 - fixed program and arguments
        [program("netstat"), "-e"], text=True, timeout=5
    )
    for line in out.splitlines():
        m = re.match(r"^\s*\S+\s+(\d+)\s+(\d+)\s*$", line)
        if m:
            return int(m.group(1)), int(m.group(2))
    return None


def net_speed(
    before: tuple[int, int], after: tuple[int, int], seconds: float
) -> NetSpeed:
    """Download/upload in Mbit/s and as a share of the line speed."""
    dt = max(0.1, seconds)
    down = max(0, after[0] - before[0]) * 8 / dt / BITS_PER_MEGABIT
    up = max(0, after[1] - before[1]) * 8 / dt / BITS_PER_MEGABIT
    return {
        "down_pct": round(min(100, 100 * down / LINK_MBPS), 2),
        "up_pct": round(min(100, 100 * up / LINK_MBPS), 2),
        "down_mbps": round(down, 2),
        "up_mbps": round(up, 2),
        "link_mbps": LINK_MBPS,
    }


NO_TRAFFIC = net_speed((0, 0), (0, 0), 1.0)  # until the first two samples


def parse_gpu(line: str) -> Gpu:
    """One CSV line of nvidia-smi (GPU_QUERY order) -> the HUD's gpu values."""
    name, load, temp, mem_used, mem_total, power, fan = [
        s.strip() for s in line.split(",")
    ]
    return {
        "name": name,
        "load": float(load),
        "temp": float(temp),
        "mem_used": float(mem_used),
        "mem_total": float(mem_total),
        "power": float(power),
        "fan": float(fan) if fan[:1].isdigit() else None,
    }


def read_gpu() -> Gpu | None:
    try:
        out = subprocess.check_output(  # nosec B603 - fixed program and arguments
            [
                program("nvidia-smi"),
                "--query-gpu=" + GPU_QUERY,
                "--format=csv,noheader,nounits",
            ],
            text=True,
            timeout=5,
        )
        return parse_gpu(out.strip())
    except (OSError, subprocess.SubprocessError, ValueError):
        # No NVIDIA GPU, or the driver is busy.
        return None


class HardwareSampler:
    """CPU load, network speed, RAM and GPU. Load and speed are the difference between
    two samples, so the last one is remembered."""

    def __init__(self) -> None:
        self._cpu: tuple[int, int] | None = None
        self._net: tuple[int, int] | None = None
        self._net_at = 0.0

    def sample_cpu(self) -> None:
        try:
            now = cpu_times()
        except (OSError, AttributeError) as exc:  # not Windows, or it failed once
            logger.debug("cpu sample failed: %s", exc)
            return
        if self._cpu:
            idle, total = now[0] - self._cpu[0], now[1] - self._cpu[1]
            if total > 0:
                live.set("cpu_load", round(100 * (1 - idle / total), 1))
        self._cpu = now

    def sample_net(self) -> None:
        try:
            now, now_at = net_bytes(), time.time()
        except (OSError, subprocess.SubprocessError) as exc:
            logger.debug("network sample failed, measuring again: %s", exc)
            self._net = None  # the next speed must not span the failed sample
            return
        if now and self._net:
            live.set("net", net_speed(self._net, now, now_at - self._net_at))
        self._net, self._net_at = now, now_at

    def step(self) -> None:
        self.sample_cpu()
        self.sample_net()
        live.set("ram", read_ram())
        live.set("gpu", read_gpu())


# ----------------------------------------------------------------------------- fans
def fan_speeds(node: dict[str, Any], out: list[Fan] | None = None) -> list[Fan]:
    """Every "... RPM" sensor in LibreHardwareMonitor's tree (GPU fans are left out)."""
    out = [] if out is None else out
    value = str(node.get("Value", ""))
    if value.endswith("RPM"):
        m = re.match(r"[\d.,]+", value)
        name = str(node.get("Text", ""))[:40]
        if m and not name.startswith("GPU Fan"):
            out.append({"name": name, "rpm": int(float(m.group(0).replace(",", ".")))})
    for child in node.get("Children", []) or []:
        fan_speeds(child, out)
    return out


def fans_step() -> None:
    try:
        with urllib.request.urlopen(FANS_URL, timeout=3) as r:  # nosec B310 - fixed local URL
            live.set("fans", fan_speeds(json.loads(r.read().decode("utf-8"))))
    except (OSError, ValueError):  # LibreHardwareMonitor not running
        live.set("fans", None)
