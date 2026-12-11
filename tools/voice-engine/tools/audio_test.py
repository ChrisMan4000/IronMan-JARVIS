"""Plays the JARVIS clip 4 ways. Tell Claude which NUMBERS you heard."""
import time
import numpy as np
import sounddevice as sd
import soundfile as sf

d, s = sf.read("voices/_jarvis_design.wav", dtype="float32")
d = d if d.ndim == 1 else d[:, 0]
d = d[: s * 3]                      # 3 seconds each


def cb_play(**kw):
    pos = [0]

    def cb(out, frames, t, status):
        chunk = d[pos[0]:pos[0] + frames]
        out[:] = 0
        out[:len(chunk), 0] = chunk
        pos[0] += frames
    t0 = time.time()
    with sd.OutputStream(samplerate=s, channels=1, dtype="float32", callback=cb, **kw):
        while pos[0] < len(d):
            time.sleep(0.05)
    return time.time() - t0


wasapi = next((i for i, h in enumerate(sd.query_hostapis()) if "WASAPI" in h["name"]), None)
print("default out:", sd.query_devices(kind="output")["name"])
tests = [("1 sd.play", lambda: sd.play(d, s) or sd.wait()),
         ("2 callback blocksize 480", lambda: cb_play(blocksize=480)),
         ("3 callback blocksize 0", lambda: cb_play()),
         ("4 callback WASAPI", lambda: cb_play(device=sd.query_hostapis(wasapi)["default_output_device"]) if wasapi is not None else print("no WASAPI"))]
for name, fn in tests:
    print(name, "...", flush=True)
    try:
        r = fn()
        print("   took", round(r, 2) if isinstance(r, float) else "", "s")
    except Exception as e:
        print("   ERROR", e)
    time.sleep(1)
