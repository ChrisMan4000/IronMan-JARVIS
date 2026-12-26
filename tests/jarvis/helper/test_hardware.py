"""helper_hardware: CPU, network, GPU and fans."""

from __future__ import annotations

import subprocess

import helper_hardware
import pytest


def test_net_speed():
    speed = helper_hardware.net_speed((0, 0), (31_250_000, 3_125_000), 1.0)
    assert (
        speed["down_mbps"] == 250.0
        and speed["down_pct"] == 100
        and speed["up_mbps"] == 25.0
    )


def test_parse_gpu():
    gpu = helper_hardware.parse_gpu(
        "NVIDIA GeForce RTX 5090, 37, 61, 9000, 32607, 120.5, [N/A]"
    )
    assert (
        gpu["name"] == "NVIDIA GeForce RTX 5090"
        and gpu["load"] == 37
        and gpu["fan"] is None
    )


def test_fan_speeds_leaves_out_gpu_fans():
    tree = {
        "Text": "PC",
        "Children": [
            {"Text": "Fan #1", "Value": "1234 RPM"},
            {"Text": "GPU Fan 1", "Value": "900 RPM"},
            {
                "Text": "CPU",
                "Value": "45 °C",
                "Children": [{"Text": "Pump", "Value": "2100 RPM"}],
            },
        ],
    }
    assert helper_hardware.fan_speeds(tree) == [
        {"name": "Fan #1", "rpm": 1234},
        {"name": "Pump", "rpm": 2100},
    ]


@pytest.fixture
def live(monkeypatch):
    fresh = helper_hardware.live.__class__({})
    monkeypatch.setattr(helper_hardware, "live", fresh)
    return fresh


def test_cpu_load_is_the_difference_of_two_samples(live, monkeypatch):
    samples = iter([(100, 200), (150, 400)])  # 50 idle of 200 ticks
    monkeypatch.setattr(helper_hardware, "cpu_times", lambda: next(samples))
    sampler = helper_hardware.HardwareSampler()
    sampler.sample_cpu()
    assert live.get("cpu_load") is None
    sampler.sample_cpu()
    assert live.get("cpu_load") == 75.0


def test_net_speed_never_spans_a_failed_sample(live, monkeypatch):
    def failed():
        raise subprocess.TimeoutExpired("netstat", 5)

    results = iter([lambda: (0, 0), failed, lambda: (9_000_000, 0), lambda: (9, 9)])
    monkeypatch.setattr(helper_hardware, "net_bytes", lambda: next(results)())
    sampler = helper_hardware.HardwareSampler()
    for _ in range(3):
        sampler.sample_net()
    assert live.get("net") is None
    sampler.sample_net()
    assert live.get("net") is not None
