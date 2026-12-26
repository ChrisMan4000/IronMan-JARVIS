# One-time setup of the optional live voice engine (NVIDIA GPU only). Own .venv in this folder, does not touch the Jarvis .venv.
# Run by the installer when 'Live voice' is ticked; by hand: powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1
# Every line also goes to %USERPROFILE%\.openjarvis\logs\live-voice-install.log. 'Continue' and not 'Stop': a warning that uv or Python
# writes to stderr must not end the script; each step checks its exit code instead. Exit codes: 0 = installed, 1 = a step failed (it says which).
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot '..\jarvis-common.ps1')
$log = Join-Path $JarvisConfigDir 'logs\live-voice-install.log'
New-Item -ItemType Directory -Force (Split-Path $log -Parent) | Out-Null
Set-Content -LiteralPath $log ("live voice install " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8
function Invoke-Logged([scriptblock]$Cmd) { & $Cmd 2>&1 | ForEach-Object { $l = "$_"; $l; Add-Content -LiteralPath $log $l -Encoding UTF8 } }
$env:UV_LINK_MODE = 'copy'   # no "Failed to hardlink files" warning when the uv cache is on another drive
Set-Location $PSScriptRoot
function Assert-LastExitCode([string]$What) {
  # ends the script when the program that ran last failed
  if ($LASTEXITCODE -eq 0) { return }
  $m = "$What failed (code $LASTEXITCODE). Details: $log. Run this script again."
  Write-Host $m -ForegroundColor Yellow
  Add-Content -LiteralPath $log $m
  exit 1
}
function Write-InstallState([string]$State) {
  # 'unfinished' or 'complete', read by Test-LiveVoiceReady
  [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot ".venv\$JarvisLiveVoiceMarker"), $State, $JarvisUtf8)
}
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
Write-Host '1/4 Python 3.12 venv' -ForegroundColor Cyan
Invoke-Logged { uv python install 3.12 }
if (-not (Test-Path $py)) { Invoke-Logged { uv venv .venv --python 3.12 }; Assert-LastExitCode 'Creating the Python environment' }
if (-not (Test-LiveVoiceReady $PSScriptRoot)) { Write-InstallState 'unfinished' }   # a finished install stays usable when this run stops before the check
Write-Host '2/4 torch for NVIDIA GPUs (CUDA 12.8)' -ForegroundColor Cyan
Invoke-Logged { uv pip install --python $py @JarvisCudaTorchArgs }
Assert-LastExitCode 'Installing torch'
Write-Host '3/4 Qwen3-TTS, faster-whisper, mood (funasr), Silero VAD, audio' -ForegroundColor Cyan
Invoke-Logged { uv pip install --python $py faster-qwen3-tts "transformers==5.16.1" faster-whisper funasr silero-vad sounddevice soundfile httpx livekit fastapi "uvicorn[standard]" websockets numpy pyttsx3 @JarvisCudaLibraries }
Assert-LastExitCode 'Installing the voice packages'
Write-Host '4/4 check' -ForegroundColor Cyan
if (-not (Test-Path $py)) { $m = "No Python environment at $py. Details: $log"; Write-Host $m -ForegroundColor Yellow; Add-Content -LiteralPath $log $m; exit 1 }
Write-InstallState 'unfinished'
Invoke-Logged { & $py -c "import torch, qwen_tts, faster_whisper, silero_vad, sounddevice; print('torch', torch.__version__, 'cuda', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')" }
Assert-LastExitCode 'The check (a package above did not install)'
Write-InstallState 'complete'
Write-Host 'DONE. Restart Jarvis: the HUD settings now show VOICE > ENGINE > QWEN LIVE. The voice models (about 10 GB) download on first start.' -ForegroundColor Green
