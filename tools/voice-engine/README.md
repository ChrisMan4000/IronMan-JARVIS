# Live voice engine (optional, NVIDIA GPU)

Gives J.A.R.V.I.S. a streaming, full-duplex voice: he starts talking after about one second, the microphone stays open while he speaks (echo cancelled), and you can cut in at any time. Say "thanks" to stop him.

- **Ears:** [faster-whisper](https://github.com/SYSTRAN/faster-whisper) + [Silero VAD](https://github.com/snakers4/silero-vad)
- **Mouth:** [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) via [faster-qwen3-tts](https://github.com/andimarafioti/faster-qwen3-tts) (real chunk streaming)
- **Echo cancel:** WebRTC AEC from the [LiveKit python SDK](https://github.com/livekit/python-sdks)
- **Brain:** unchanged. The HUD still answers (tools, smart home, chat log); this engine is only ears and mouth.

## Install
Pick **Qwen live voice** on the installer's voice page (one voice only: then neither Kokoro nor Chatterbox is installed; offered on PCs with an NVIDIA GPU), or run once:
`powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1`
It makes its own `.venv` here (about 6 GB with CUDA torch) and writes every line to `%USERPROFILE%\.openjarvis\logs\live-voice-install.log`. The voice models (about 10 GB) download on first start. Needs about 8 GB of free GPU memory next to the language model.

## Use
Jarvis starts the engine itself (`tools\services.ps1`, log `%USERPROFILE%\.openjarvis\logs\qwen-voice-8767.err.log`). In the HUD: gear > **VOICE** > **ENGINE: QWEN LIVE**, then pick a voice (designed, 9 Qwen characters, or any clip in `%USERPROFILE%\.openjarvis\voices`, cloned) and a style (dramatic, calm, whisper, butler, your own...). Clip voices keep the style of their recording. **MORE** has start speed, interrupt sensitivity and stop words. CHATTERBOX switches back to the server voice (only if one was installed). Cloned clip voices speak at temperature 0.7 so one sentence sounds like the next; one clean take of 10-20 s works best.

**Mood (optional):** gear > **MOOD** > READ MY MOOD, or tick it in the installer. emotion2vec+ large reads the sound of your voice next to Whisper (`jarvis_voice/mood.py`; 2 GB download the first time, about 0.9 GB of GPU memory).

## Files
`jarvis_voice/hud_server.py` (HUD service, port 8767: the routes), `voice_service.py` (its state and actions), `hud_engine.py` (one HUD page), `voice_library.py` (voices and clips), `engine.py` (barge-in loop), `echo.py` (his own loudness at the microphone), `tts.py`, `stt.py`, `vad.py`, `aec.py`, `audio.py`, `spectrum.py` (frequency bands for the 3D spectrogram), `wav.py` (one spoken question as a WAV file, for a phone widget); HUD side: `frontend/public/hud-voice2.js`, `hud-terrain.js`. Settings: `config.toml`. Tests: `.venv\Scripts\python.exe -m pytest tests -q`. Stand-alone test without the HUD: `start.ps1 -Type`.
