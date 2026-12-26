"""Log lines of the voice service."""

import time


def log(*parts: object) -> None:
    """With time, written at once: stdout goes to a file in ~/.openjarvis/logs."""
    print(time.strftime("%H:%M:%S"), *parts, flush=True)
