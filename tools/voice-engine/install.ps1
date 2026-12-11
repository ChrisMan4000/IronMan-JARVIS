# One-time setup of the optional live voice engine (NVIDIA GPU only). Own .venv in this folder, does not touch the Jarvis .venv.
# Run by the installer when 'Live voice' is ticked; by hand: powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
Write-Host '1/4 Python 3.12 venv' -ForegroundColor Cyan
uv python install 3.12
if (-not (Test-Path $py)) { uv venv .venv --python 3.12 }
Write-Host '2/4 torch for NVIDIA GPUs (CUDA 12.8)' -ForegroundColor Cyan
uv pip install --python $py "torch>=2.7" "torchaudio>=2.7" --index-url https://download.pytorch.org/whl/cu128
Write-Host '3/4 Qwen3-TTS, faster-whisper, Silero VAD, audio' -ForegroundColor Cyan
uv pip install --python $py faster-qwen3-tts "transformers==5.16.1" faster-whisper silero-vad sounddevice soundfile httpx livekit fastapi "uvicorn[standard]" websockets numpy pyttsx3 pytest pytest-asyncio nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"
Write-Host '4/4 check' -ForegroundColor Cyan
& $py -c "import torch, qwen_tts, faster_whisper, silero_vad, sounddevice; print('torch', torch.__version__, 'cuda', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
if ($LASTEXITCODE -ne 0) { Write-Host 'The check failed: a package above did not install. Run this script again.' -ForegroundColor Yellow; exit 1 }
& $py -m pytest tests -q
Write-Host 'DONE. Restart Jarvis: the HUD settings now show VOICE > ENGINE > QWEN LIVE. The voice models (about 10 GB) download on first start.' -ForegroundColor Green
