# Runs in the "Jarvis Server" terminal tab (started by start-jarvis.ps1).
# First it fetches the Whisper speech model WITH a progress bar if it is missing (first start after an install),
# then it starts the server. A separate script because a wt command line must not contain semicolons.
param(
  [Parameter(Mandatory)][string]$Model,
  [ValidateSet('lmstudio', 'cloud')][string]$Engine = 'lmstudio',
  [int]$Port = 8000
)
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
if (-not (Test-ModelId $Model)) { Write-Host "The model name has unexpected characters, the server is not started: $Model" -ForegroundColor Red; exit 1 }
$Repo = Split-Path -Parent $PSScriptRoot
Set-Location $Repo
Write-Host "Jarvis server: checking the speech model..." -ForegroundColor Cyan
& uv run --no-sync python (Join-Path $PSScriptRoot 'whisper_fetch.py')
Write-Host "Starting the Jarvis server. The first start can take a minute or two, please wait." -ForegroundColor Cyan
& uv run --no-sync jarvis serve --engine $Engine --model $Model --port $Port --agent orchestrator
