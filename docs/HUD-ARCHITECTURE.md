# J.A.R.V.I.S. HUD (IronMan-JARVIS) – Technical Architecture

**HUD version:** shown in the bottom right corner of the HUD (kept in `frontend/public/hud-version.js`).
This document describes the HUD and the programs around it. The general OpenJarvis engine is documented upstream in `docs/architecture/` (overview, engine, agents, memory, security, query flow).

## 1. In three sentences
The HUD is one full-screen web page (`hud.html`, vanilla JavaScript drawing on a canvas, plus a WebGL brain) served by a small Vite web server on port 5173, which reads live numbers from a Python helper and talks to the OpenJarvis Python server (FastAPI) that sends questions either to a local language model in LM Studio or, if the installer was told to use an API key, to an AI provider over the internet. Speech comes in through a local wake-word service and faster-whisper and goes out through Kokoro or Chatterbox voices, all on your own PC. PowerShell scripts start and stop every service in order, and an Inno Setup installer sets it all up.

## 2. Technologies
| Part | Technology | Where |
|---|---|---|
| HUD page | HTML + vanilla JavaScript, Canvas 2D, WebGL (three.js, local copy), no framework | `frontend/public/hud.html`, `hud-*.js`, `vendor/three`, `vendor/world-atlas` |
| Web server for the HUD | Vite (Node.js); the main React 19 + TypeScript + Tailwind app and PWA live in the same project | `frontend/` |
| Jarvis server | Python 3.10+, FastAPI, OpenAI-compatible `/v1` API, started with `uv` | `src/openjarvis/` (`server/`, `engine/`, `agents/`, `memory/`, `speech/`, …) |
| Language model | LM Studio (local), model, context size and reasoning are switched inside the HUD | port 1234 |
| Language model (alternative) | An AI provider over the internet: engine `cloud` (OpenAI, Anthropic, Google, OpenRouter and more). Chosen on the first installer page; the key lives in a Windows user environment variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, plus `OPENAI_BASE_URL` for another provider), never in a file | `src/openjarvis/engine/cloud.py` |
| Which engine is used | `~/.openjarvis/jarvis-engine.txt` holds `lmstudio` or `cloud`, `jarvis-model.txt` the model name; `config.toml` has the matching `[engine] default` | read by `start-jarvis.ps1` |
| Helper (live numbers) | Python: CPU, network, GPU (nvidia-smi), fans, connections + location, CO2, loaded model, tool lights, benchmark | `tools/hwstats.py`, `tools/helper_*.py` |
| Wake word | Python service in its own virtual environment (only if set up) | `tools/npu/wake_service.py` |
| Voice | faster-whisper (listening); ONE voice chosen by the installer: Kokoro or Chatterbox (server, `[speech] tts_backend`) or the Qwen live voice (`tools/voice-engine`, then `tts_backend = "none"`) | `src/openjarvis/speech/`, `tools/voice-setup.ps1`, `tools/voice-engine/` |
| LAN gateway (optional) | Python HTTPS + password proxy for phone / second PC | `tools/gateway.py` |
| Performance core (optional) | Rust workspace | `rust/` |
| Automation | PowerShell: start, stop, install, uninstall, services | `start-jarvis.ps1`, `tools/services.ps1`, `tools/stop-jarvis.ps1`, `install-jarvis.ps1` |
| Installer | Inno Setup | `installer/ironman-jarvis.iss` |

## 3. Processes and ports (all on 127.0.0.1 unless noted)
| Port | Program | Started by |
|---|---|---|
| 1234 | LM Studio (model engine) | `start-jarvis.ps1` (step 1–2); **not started at all when `jarvis-engine.txt` says `cloud`** |
| 8000 | Jarvis server (FastAPI) | `start-jarvis.ps1` (own terminal tab) |
| 5173 | HUD web server (Vite) | `tools/services.ps1` |
| 8765 | helper (live numbers) | `tools/services.ps1` |
| 8766 | wake-word service | `tools/services.ps1` (only if set up) |
| 8767 | Qwen live voice (`qwen-voice-8767`) | `tools/services.ps1` (only if installed) |
| 8443 | LAN gateway (HTTPS + password, 0.0.0.0) | only after `tools/setup-remote-access.ps1` |

Start order: Services tab (backup watcher, helper, HUD web server, wake word, live voice, gateway) → browser with the HUD → LM Studio → model → server. The browser comes first so the HUD opens even when the model load is slow; each step is noted in `logs\scripts.log`. The Services tab shows one self-updating box (no other lines) with the graphics memory of each program; `/v1/speech/health` and the live voice's `/status` tell it which speech models are loaded. Warm-up after start: the language model always; the server voice and its Whisper only without the live voice (the live voice warms itself). On the API-key path the first two steps are skipped and the server is started with `--engine cloud`. The **Jarvis** desktop icon starts everything, **Stop Jarvis** (`tools/stop-jarvis.ps1`) stops it all.

## 4. The HUD page
* `hud.html` is the frame: styles, page body and the script tags in load order. `hud-start.js` starts all parts in order. `hud-frame.js` draws every panel on one canvas each frame (`box()`, `tx()` from `hud-draw.js`, one unit `u` scales everything to the screen, 5120×1440 down to phones).
* Chat and data: `hud-text.js` (text rules without page access), `hud-log.js`, `hud-chat.js`, `hud-history.js`, `hud-approvals.js`, `hud-token-counter.js`, `hud-data.js` (server, helper, savings), `hud-weather-data.js`, `hud-models.js` (model, reasoning, context).
* Drawing: `hud-draw.js`, `hud-panels.js`, `hud-map.js`, `hud-neural.js`, `hud-brainview.js` (brain, wings, title), `hud-ring.js` (without WebGL), `hud-ring-shape.js` (its shape, also for the intro), `hud-phone.js`. `hud-webgl.js` holds the shader helpers of brain and spectrogram.
* Voice: `hud-voice.js` (recorded path), `hud-voice2.js` (live engine), `hud-voice-settings.js`, `hud-chatterbox-voices.js`. Settings: `hud-settings-model.js` (names, defaults, rules), `hud-settings-store.js` (load, save, announce), `hud-panel-frame.js` (metal frame). `hud-settings.js` (the panel, with `hud-smart-home.js`) and `hud-weather.js` hold the two larger views.
* `hud-shared.js` – shared layout and hand-over object `window.JarvisHud`; its header lists the load order and every name that scripts share (panels, wings, map area, captured texts, brain, hooks `onAsk` / `onLogLine`).
* `hud-boot-scene.js`, `hud-boot.js` – cinematic intro: pieces fly in, texts of the first frame are captured and replayed, panels unroll, then fade-out (about 6 s, click skips).
* `hud-brain.js` - the living vortex brain in the centre (WebGL feedback effect in the style of the Geiss music visualiser: a voice wave, a beating two-lobed core and nerve fibres, pulled inward like a tunnel and pushed outward while Jarvis speaks; 120 steps per second; the intro builds it from single pixels sucked in from the whole screen; replaces the centre ring).
* World map ("NETWORK TRAFFIC // WORLD"): land from `vendor/world-atlas/land-110m.json` sampled into dots; connections come from the helper (`netstat` → public IPs → offline DB-IP database `tools/dbip.mmdb`); home point from `hud-home.js` (`HOME_CFG`, written by `tools/set-home-city.ps1`).
* `hud-mood.js` – mood reading: chat line, tag for the question, settings section MOOD.
* `hud-terrain.js` – 3D spectrogram in the audio box (WebGL height map, only with a real graphics card; switch `terrain` in the settings). One sound at a time: orange = microphone, blue = Jarvis. With the live voice the engine sends ready frequency bands (`spec` messages), otherwise the browser analyses the sound. `hearing` tells the HUD at once that you talk over Jarvis.
* `hud-wave.js` – the NEURAL CORE picture (WebGL 2, only with a real graphics card; without one or with `?nowave` the old brain cloud of `hud-neural.js` stays). A wave of points in a 12 second loop: wave, smear, crushed to a line, built up again; the activity stands in its centre as a number made of points. The intro starts it at the line.
* `hud-talk.js` – only active with `?talk=1` in the address: a tap-to-talk start for a phone widget. The engine side is route `/wav` on 8767 (`hud_server.py`, `wav.py`).
* SYSTEM DIAGNOSTICS bars: last answer against your average (kept in the browser, `jvDiag1`). CORE STATUS: Mbps from the helper.
* `hud-local.js` – private extension hooks of this PC (not part of the public project). `hud-version.js` – version number.
* Data in: helper `GET http://127.0.0.1:8765/` (every ~0.8 s), server `/v1` (chat, streaming), weather (Open-Meteo), CO2 (NOAA).

## 5. Question flow
Voice (wake word or F6) → faster-whisper (+ mood, if switched on) → text → HUD → Jarvis server `/v1` → agent (memory, optional tools: web search via Firecrawl, news, documents via Big RAG, Hue, Tado, Sonos, Oxxify) → LM Studio model **or the AI provider (engine `cloud`)** → streamed answer → HUD (confidence, sources as links, tool lights) → the chosen voice (Kokoro, Chatterbox or the Qwen live voice).

## 6. Security and privacy
* All Jarvis ports listen on `127.0.0.1` only; the optional gateway (8443) adds HTTPS and a password and is the trust boundary for the LAN.
* `code_interpreter`, `file_read`, `shell_exec` are off by default; upstream analytics are off.
* Internet use: weather, CO2, one-time downloads (models, wake word, location database) and only if enabled: web search, news feeds, Hue bridge, Tado. **On the API-key path every question also leaves the PC and goes to the chosen AI provider** - that is the one setting that moves the trust boundary off this machine.
* Secrets (`hue-key.txt`, `tado-token.json`, Firecrawl key, gateway password) stay on the PC and are never shared.

## 7. Versioning and history
`frontend/public/hud-version.js` → `window.HUD_VERSION`. Change it there only. The number after the dot counts the iterations: add 1 with every commit that changes the HUD files (`hud.html`, `hud-*.js`, `hud.webmanifest`).
| Version | Date | Changes |
|---|---|---|
| v1.69 | 2027-01-02 | No HUD page change. Tools run again with LM Studio (`engine/_openai_compat.py`: `logprobs` only for requests without tools); upstream OpenJarvis merged up to 145b366d; Whisper `auto` falls back to the processor |
| v1.68 | 2027-01-02 | NEURAL CORE box: wave of points with the activity in its center (`hud-wave.js`, WebGL 2, `?nowave` = old cloud); fonts Saira Condensed, IBM Plex Mono, Geist; arrow buttons on the fold rows of the settings (`foldRow`); a follow-up question after a web answer gets its own search; confidence measured from token probabilities (`engine/token_confidence.py`) |
| v1.67 | 2026-12-26 | code clean-up, same look: the scripts of `hud.html` moved into 27 `hud-*.js` files, `tests/hud` covers them; helper, gateway and voice engine split into smaller modules (`helper_runtime.py`, `helper_live.py`, `gateway_auth.py`, `voice_service.py`, `hud_engine.py` …), installer steps into `tools/jarvis-models.ps1`, `jarvis-processes.ps1`, `wake-word-setup.ps1`, `document-search-setup.ps1`, settings, status box and windows into `jarvis-settings.ps1`, `jarvis-status.ps1`, `jarvis-window.ps1`; Chatterbox voice split into `chatterbox_*.py`, speech errors of every voice go to `voice.log` (`voice_log.py`) |
| v1.00 | 2026-11-06 | first numbered release of the HUD: version shown in tab and CORE STATUS; this document |
| v1.43 | 2026-11-06 | the number after the dot now counts the iterations (git commits that changed the HUD files; 42 before this one); the private home world page has its own number |
| v1.66 | 2026-12-22 | 3D voice spectrogram in the audio box (`hud-terrain.js`, engine messages `spec` and `hearing`, switch 3D AUDIO); CORE STATUS shows bandwidth; diagnostics bars = last answer against average; trash button drops answers still on the way; parts for a phone widget (`hud-talk.js`, `wav.py`) |
| v1.65 | 2026-12-22 | settings: MOOD block in two columns (hints as tooltips, certainty inside the tones fold); X next to VOICE renames/deletes clip voices (`POST /voice` on 8767, `edit_clip` in `hud_server.py`) |
| v1.64 | 2026-12-21 | mood reading (`hud-mood.js`, `tools/voice-engine/jarvis_voice/mood.py`, emotion2vec+ large): the engine sends the mood with the words, the HUD tags that one question `[mood: sad]`, the rules in `SOUL.md` pick the tone (`src/openjarvis/prompt/mood_tones.py`, `/v1/speech/mood-tones`); installer page Mood; Services box with graphics memory per program; no second Whisper in the server with the live voice |
| v1.63 | 2026-12-20 | voice says short forms, %, money and units as words (EN + DE) and does not pause after z.B. / e.g. (`speakable.py`, `sayable()`); Qwen chosen = no Chatterbox in settings, no Chatterbox stand-in, console install offers Qwen only |
| v1.62 | 2026-12-17 | Chatterbox voice starts with a 1 s cushion (it ran at about real time and cut in and out while the GPU was busy); live voice: styles work on designed voices (spoken by the VoiceDesign model), stronger style words, clone voices at temperature 0.7; installer: one voice only (Kokoro, Chatterbox or Qwen live), reruns keep installed parts, phone access on the last page; HUD opens before the model loads; Services tab: one self-updating list of everything that runs |
| v1.61 | 2026-12-14 | phone: microphone question right at the start; the gateway can show local dashboards listed in `gateway/apps.json` (`{"name": port}`) under `/<name>/`, behind the same login. Memory and warm-up use the model that is loaded, so a model switch no longer brings the old one back. Live voice collects 1.2 s of audio first, so a busy GPU is not heard as holes. Weather shows snow instead of rain when it snows |
| v1.60 | 2026-12-14 | phone: talk over Jarvis (own microphone and echo check per phone, one WebSocket `/voice/phone`); token counter and trash button above the chat box, smaller model picker |
| v1.59 | 2026-12-14 | phone: live voice through the gateway, the old voice speaks if the engine is off |
| v1.58 | 2026-12-14 | phone: the WebGL brain, no more overlapping header, buttons, version label and settings panel |
| v1.57 | 2026-12-14 | settings survive a restart even if the browser clears its storage; Smart Home: Oxxify SET UP opens its own window |
| v1.56 | 2026-12-12 | Settings: SMART HOME fold-out (one card per device with address, test and Tado login, plus your own devices); live voice: ADD VOICE > UPLOAD AUDIO makes a clone voice, voice list shows the English characters only |
| v1.55 | 2026-12-11 | optional live voice engine (NVIDIA only, `tools/voice-engine`), ENGINE switch in the VOICE settings; the HUD remembers the last loaded model |
| v1.54 | 2026-12-07 | HARDWARE box: new RAM bar (DDR5-6800) above the VRAM bar (GDDR7-28000); PC/CPU data is blue and GPU data is orange across the HUD; the helper reports system RAM |
| v1.53 | 2026-12-05 | Tado: "new code" and "skip" buttons in the setup, Tado login in the HUD settings (SMART HOME) |
| v1.52 | 2026-12-03 | installer rework: the AI can also run at a provider (engine `cloud`, `jarvis-engine.txt`), new wizard page order with a smart-home gate, new device pages, web search providers, uv error 448 repair. No change to the HUD page itself. |
