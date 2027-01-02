<p align="center">
  <img src="docs/images/jarvis-header.gif" alt="IronMan J.A.R.V.I.S. – An IronMan-Style Web-Interface with all the Bells &amp; Whistles" width="920">
</p>

*Tony Stark had a billion dollars and a genius brain. I had a Claude chat and about 120 hours.*

![The IronMan J.A.R.V.I.S. HUD](docs/images/hud-screenshot.png)
<sub>The HUD at 5120x1440. Click the image to see it full size.</sub>

![The same HUD, with an orange box on every panel telling you what it shows and where its data comes from](docs/images/hud-annotated.png)
<sub>Every orange box says what that panel shows and where it gets its data.</sub>

<p align="center"><a href="docs/images/hud-settings.png"><img src="docs/images/hud-settings.png" alt="The settings panel (gear, top left) with voice, mood, listening, chat and smart home options" height="373"></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<a href="docs/images/hud-phone.png"><img src="docs/images/hud-phone.png" alt="The HUD v1.61 on an iPhone: the brain in the middle, chat box and message bar below" height="373"></a><br><sub>Left: the settings panel (gear, top left): display with the 3D audio switch, voice engine with voice and style, mood, listening, chat and smart home. Right: the same HUD on an iPhone (v1.61): tap the brain to talk.</sub></p>

> <sub><i>**Credit where it is due:** this is a **fork of [OpenJarvis](https://github.com/open-jarvis/OpenJarvis)** (Apache-2.0). The brain, the server and the engine are theirs. I added the full-screen HUD, voice, smart-home tools and installer on top. Please go give the original project a star. The original README is in [docs/OPENJARVIS-README.md](docs/OPENJARVIS-README.md).</i></sub>

<p align="center">
  <a href="https://github.com/ChrisMan4000/IronMan-JARVIS/releases/latest/download/IronMan-JARVIS-Installer.exe"><img src="docs/images/install-button.svg" alt="Install J.A.R.V.I.S. (download IronMan-JARVIS-Installer.exe for Windows 11)" width="350"></a>
</p>

<p align="center"><a href="https://huggingface.co/spaces/ChrissUser/IronMan-JARVIS-HUD">Try the HUD in your browser: live demo on Hugging Face</a> <sub>(simulated data, scripted replies)</sub></p>

## 🤝 The honest part

> <i>🏹 Local AI is a [countervailing technology](https://www.lesswrong.com/posts/TuBYwefHQLDXttwdP/countervailing-technologies) (Samuele Marro): it moves power back towards the little guy. Nobody can switch it off, charge for it or read along. Jarvis is my little crossbow.</i>

- I am **not a developer**. This is my **first GitHub project**, **vibe coded** in about **28 days**, first in the free Claude chat, later in a paid plan.
- Then Claude cleaned up the code with [desloppify](https://github.com/peteromallet/desloppify), a code-quality scanner for AI-written code: shared helpers instead of copies, clearer names, safer scripts and about 1,000 automatic tests. The score went from 18 to 86 out of 100 (average of Python 87.9, HUD 84.6 and PowerShell 86.2).

  <p align="center">
    <a href="docs/images/desloppify-scorecard.png"><img src="docs/images/desloppify-scorecard.png" alt="desloppify scorecard for IronMan-JARVIS: score 86.2" width="600"></a>
  </p>
- It runs great on my PC (Nvidia RTX 5090, Intel Core Ultra 9, 64GB RAM and SSD on Win11). It adapts the models and tools to your specific hardware, so a decent laptop should run it as well with a lighter model.
- Be nice. Open an issue if something breaks and tell me what you saw.

## ✨ What you get

On top of [OpenJarvis's own features](https://openjarvis.stanford.edu/#features):

- 🖥️ **Full-screen HUD:** live GPU/CPU gauges, internet search, local telemetry, a 3D spectrogram of your voice, weather, CO2, a world map of your network connections, a living, voice-reactive vortex brain, a glitching particle wave with the activity in its center, a cinematic intro, a settings panel (gear, top left) and a weather detailed view (hourly charts for temperature, UV, wind, rain, humidity, visibility, pressure). Phone otimized version included.
- 🎙️ **Talk to it:** say "Hey Jarvis" or press **F6**; **Esc** stops it. Local speech recognition (faster-whisper) and voice (Kokoro, or Chatterbox Multilingual V3 / V2 / Turbo with 5 extra voices and streamed speech), chosen for your PC by the installer. Speak any language: it answers in it. Or pick the **Qwen live voice** instead (NVIDIA only) full duplex, so you can talk over Jarvis and it stops the moment you speak. Setup: see *Live voice* below.
- 🎭 **It hears your mood (optional):** only with the Qwen live voice, Jarvis listens to *how* you say something (angry, disgusted, fearful, happy, neutral, sad, surprised), in any language, and answers in a fitting tone: calm when you are angry, warm when you are sad, playful when you are happy. The chat shows what it heard and how it replies (on/off switch in settings). You can change the tone for every mood. Everything stays on your PC. Setup: see *Mood* below.
- 🏠 **Local by default:** the AI runs on your PC through [LM Studio](https://lmstudio.ai/developers), which also lets you download and run the latest free, open-source (open-weight) models from Meta, Google, Microsoft, OpenAI, Alibaba and Europe's own Mistral: no subscription, no usage cost, no account. Switch model, context size and reasoning/thinking inside the HUD.
- ☁️ **Or your own API key (optional):** if your PC is too slow for a good local model, the first installer page lets you use [Anthropic](https://console.anthropic.com/settings/keys) (Claude), [OpenAI](https://platform.openai.com/api-keys), [Google](https://aistudio.google.com/apikey) (Gemini) or any provider that speaks the OpenAI format instead. Then your questions go to that company and cost money per question; LM Studio is not installed. Speech, voice and your own documents search stay on your PC either way.
- 💡 **Smart home (optional):** [Philips Hue](https://www.philips-hue.com/en-us/explore-hue) smart lights, [Tado](https://www.tado.com/en) smart heating, a [Sonos](https://www.sonos.com) speaker or soundbar (play, pause, etc.) and an [Oxxify](https://oxxify.eu/) ventilation unit. Every change is read back, so Jarvis cannot just claim it worked. Addresses, a connection test and the Tado login are in the HUD settings under SMART HOME. The installer also asks about any other device that follows an open standard ([Matter](https://csa-iot.org/all-solutions/matter/), [Home Assistant](https://www.home-assistant.io/), [MQTT](https://mqtt.org/)) and saves what you enter, but **the control for those is not in this version yet**.
- 🔎 **Web search, news and documents (optional):** web search through the provider you pick in the installer - [Firecrawl](https://www.firecrawl.dev/), [Tavily](https://app.tavily.com/home), [DuckDuckGo](https://duckduckgo.com) (no key needed), [You.com](https://api.you.com/) or [Serply](https://serply.io/) - news headlines, and questions about your own files (1,000s are ok) with the LM Studio plugin [Big RAG](https://lmstudio.ai/mindstudio/big-rag) (that part needs LM Studio even on the API-key path). Sources are always clickable links to the actual docs.
- 💭 **Memory:** tell it "my car is a blue Beetle" and it still knows in the next chat (stored only on your PC).
- 📈 **Honest answers:** every answer shows its confidence %, predictions are in _italic_, two lights show whether web or document search was used.
- 💶 **Cost comparison:** what the same tokens would have cost on cloud models.
- 🛡️ **Privacy first:** upstream analytics are switched off, all Jarvis ports listen on `127.0.0.1` only.
- 🖱️ **Two desktop icons:** **Jarvis** starts everything, **Stop Jarvis** shuts it all down.

## 🗺️ How it fits together

<p align="center">
  <img src="docs/images/architecture.png" alt="Architecture diagram: the HUD talks to the Vite dev server, which proxies to the OpenJarvis server; the server calls either LM Studio on your PC or, if you chose an API key, an AI provider over the internet, plus the speech stack and your smart-home devices, and reads their state back. Jarvis Services feed the HUD, the gateway lets a phone in over HTTPS, and the optional Live voice engine talks to the HUD over a WebSocket on port 8767." width="100%">
</p>

The HUD is just a page served by Vite; everything it asks for goes through the OpenJarvis server on `127.0.0.1:8000`. That server picks the tools, calls your model - in LM Studio on your PC, or at the AI provider whose key you entered in the installer - and reads every smart-home change back, so it cannot just claim it worked. The gateway is optional and only there to reach the HUD from your phone.

<sub>Diagram drawn with <a href="https://github.com/cathrynlavery/diagram-design">diagram-design</a> (MIT).</sub>

## 🧰 What you need

| | |
|---|---|
| OS | **Windows 11** with Windows PowerShell 5 (the built-in blue one) |
| GPU | NVIDIA recommended. Without one the HUD still runs (no GPU gauges) with a smaller model. |
| RAM | 16 GB works with a small model; 64 GB on my PC. |
| Disk | about **25 GB** free (project ~3 GB, default model ~16 GB; a small model is ~4 GB). The bigger Chatterbox voice needs about 12 GB more. |
| Browser | Firefox (what I use). Allow the microphone. |

## 🚀 Install

**Recommended:** download [IronMan-JARVIS-Installer.exe](https://github.com/ChrisMan4000/IronMan-JARVIS/releases/latest/download/IronMan-JARVIS-Installer.exe) and double-click it as a normal user (not as administrator). It asks its questions in its own window, in this order: **where the AI runs** (LM Studio on your PC, or your own API key at a provider), then the language model, speech recognition, voice, mood reading (only with the Qwen live voice), wake word, document search, web search, and finally **whether you want smart home devices** - only then come the pages for Hue, Tado, Sonos, Oxxify and any other device - plus your city. It downloads what is missing (Git, uv, Node.js, Rust, LM Studio unless you chose a provider, the models) and shows the progress. For Tado your browser opens once: **sign in to your Tado account first**, then approve. The installer is not code-signed: Windows SmartScreen warns, click "More info" > "Run anyway". Log: `%USERPROFILE%\.openjarvis\install-log.txt`.

**Advanced, with Git** (normal PowerShell, not administrator):

```powershell
cd $env:USERPROFILE
git clone -b ironman https://github.com/ChrisMan4000/IronMan-JARVIS.git
cd IronMan-JARVIS
powershell -ExecutionPolicy Bypass -File .\install-jarvis.ps1
```

It asks the same questions in the console; run it again to change a choice. Then double-click the **Jarvis** icon. It asks for your city for the HUD weather; change it later with `powershell -ExecutionPolicy Bypass -File tools\set-home-city.ps1`.

## ⚙️ Optional parts

- **Document search:** answer **y** to the document step, put your files in the documents folder (`JARVIS_DOC_ROOT`, default `Documents\ORACLE`), let the Big RAG plugin index them once in an LM Studio chat, then run `uv run --no-sync python tools\ragcache.py` (again after every re-index). Indexing thousands of files takes hours.
- **Phone or second PC (home network only):** run `powershell -ExecutionPolicy Bypass -File .\tools\setup-remote-access.ps1`. It creates a certificate, asks for a password and opens port 8443 for your home network. Then open `https://<your-PC-IP>:8443/hud.html`. On an iPhone, "Add to Home Screen" gives a fullscreen JARVIS icon. With the live voice installed on the PC, the phone uses it too and you can talk over Jarvis there as well; iOS asks for the microphone once per app start. Other local web dashboards can sit behind the same login: list them in `%USERPROFILE%\.openjarvis\gateway\apps.json` as `{"name": port}` and open `https://<your-PC-IP>:8443/<name>/`.
- **Change the voice later:** `powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask`. After a GPU voice is installed add packages with `uv pip install` only, **never** `uv sync` (it removes the hand-added GPU packages).
- **Memory:** `uv run --no-sync jarvis memory list` shows what it remembers, `uv run --no-sync jarvis memory clear` forgets everything. Turn it off with `[memory] enabled = false` in `config.toml`.
- **Accuracy benchmark:** `uv run --no-sync python tools\bench.py` (10 read-only questions; the HUD shows the score).
- **Live voice (NVIDIA only):** a second voice engine you can talk over: it streams its answer while speaking (Qwen3-TTS), hears you through its own echo cancelling and stops the moment you start talking; "thanks" ends it silently. Pick it as **the** voice in the installer (one of Kokoro, Chatterbox or Qwen live voice; offered only on PCs with an NVIDIA card, about 16 GB download; then no other voice is installed) or run `powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1` later. Then pick it in the HUD settings under VOICE > ENGINE; ADD VOICE > UPLOAD AUDIO turns a 10-20 second recording into a new voice (here are some famous [ones](https://1drv.ms/f/c/5ece26c3d5b83db7/IgDTkrl8q8PIRbjlOUQzimdWAfP6mioxCAx5pbQTa-2KK9E?e=GKeWRf)), and the X next to VOICE renames or deletes it; its hint links to [movie-sounds.org](https://movie-sounds.org/) for clips and to a free [audio cleanup](https://katana.video/cleanup-audio) tool. Under STYLE pick a speaking style or type your own. Details and voices: [tools/voice-engine/README.md](tools/voice-engine/README.md). If the install fails, its log is `%USERPROFILE%\.openjarvis\logs\live-voice-install.log`.
- **Mood (NVIDIA only, needs the live voice):** tick it in the installer or switch it on later in the HUD settings under MOOD. The open model [emotion2vec+ large](https://huggingface.co/emotion2vec/emotion2vec_plus_large) then reads the sound of your voice next to Whisper: 2 GB download the first time, about 0.9 GB of graphics memory, no noticeable delay. Under TONES, CERTAINTY you write how Jarvis should answer; the lines are kept in `%USERPROFILE%\.openjarvis\SOUL.md`. MINIMUM CERTAINTY (in the same fold) makes it ignore weak guesses. With the built-in voices RYAN or AIDEN the voice itself gets softer or livelier too. It can be wrong: a frightened voice often sounds sad to the model, so clear words like "worried" or "Angst" decide there.
- **What runs:** the minimized **Jarvis Services** window shows one box that updates itself: the Jarvis server, LM Studio and its model, every helper program, the voice, Whisper and the mood reader, with the graphics memory each one uses.

## 🌐 Privacy and safety

- **Over the internet:** weather (Open-Meteo), CO2 (NOAA), one-time downloads (models, wake word, location database), and only if you enable them: web search queries (to the provider you picked), news feeds, your Hue bridge, your Tado account, and - **only if you chose an API key instead of LM Studio** - every question you ask, which then goes to that AI company. No usage data is sent anywhere.
- `code_interpreter`, `file_read` and `shell_exec` are **off** by default: text from a web page or document could trick a model into using them.
- Never share `hue-key.txt`, `tado-token.json` or your Firecrawl key, and do not tell Jarvis passwords (they could end up in its memory file).
- In this project the e-mail and phone patterns of OpenJarvis's taint check are removed (they blocked ordinary web searches), so such details in a chat can end up in a search query.

## 🧹 Uninstall

Installed with the .exe: remove **IronMan Jarvis (J.A.R.V.I.S.)** in Windows Settings > Apps (searching for "jarvis" finds it). Installed with Git: run `powershell -ExecutionPolicy Bypass -File .\uninstall-jarvis.ps1` in the project folder (type `UNINSTALL` to confirm). Both remove the project, its settings in `%USERPROFILE%\.openjarvis` and the desktop icons; they never touch Git, Node, uv, Rust, LM Studio or your downloaded models.

## 📜 License and thanks

Apache License 2.0, same as OpenJarvis (see [LICENSE](LICENSE); changed and added files in [NOTICE](NOTICE)). Forked from OpenJarvis `1a9c8cf`, merged with upstream `aa0faf8`. Huge thanks to the [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) team, [LM Studio](https://lmstudio.ai/developers), [Kokoro](https://github.com/hexgrad/kokoro), [Chatterbox](https://github.com/resemble-ai/chatterbox), [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) (via [faster-qwen3-tts](https://github.com/andimarafioti/faster-qwen3-tts)), [Silero VAD](https://github.com/snakers4/silero-vad), [LiveKit python-sdks](https://github.com/livekit/python-sdks) (echo cancelling), [Whisper](https://github.com/openai/whisper) (via [faster-whisper](https://github.com/SYSTRAN/faster-whisper)), [emotion2vec+](https://github.com/ddlBoJack/emotion2vec) (mood, via [FunASR](https://github.com/modelscope/FunASR), Alibaba Group; [model license](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)), [openWakeWord](https://github.com/dscripka/openWakeWord), [Open-Meteo](https://open-meteo.com), [NOAA Global Monitoring Laboratory](https://gml.noaa.gov/ccgg/trends/) (CO2 data), [DB-IP](https://db-ip.com) (IP geolocation), [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor), [Firecrawl](https://www.firecrawl.dev) and [world-atlas](https://github.com/topojson/world-atlas) (map data from [Natural Earth](https://www.naturalearthdata.com)). The architecture diagram was drawn with [diagram-design](https://github.com/cathrynlavery/diagram-design). Built with a lot of help from [Claude](https://claude.ai). Next version: a useful agents setup.

*Fan project, not affiliated with Marvel, Disney or the OpenJarvis authors. "Iron Man" and "J.A.R.V.I.S." are their owners' trademarks and are used here as a homage.*

<p align="center">
  <a href="https://www.buymeacoffee.com/ChrisCathode"><img src="https://img.buymeacoffee.com/button-api/?text=Buy%20me%20a%20Beer&emoji=&slug=ChrisCathode&button_colour=FFDD00&font_colour=000000&font_family=Cookie&outline_colour=000000&coffee_colour=ffffff" alt="Buy me a Beer"></a>
</p>
