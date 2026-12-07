# Runs in the "Jarvis Server" terminal tab (started by start-jarvis.ps1).
# First it fetches the Whisper speech model WITH a progress bar if it is missing (first start after an install),
# then it starts the server. A separate script because a wt command line must not contain semicolons.
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9._:/@+-]+$')][string]$Model,
  [ValidatePattern('^[a-z]+$')][string]$Engine = 'lmstudio',
  [int]$Port = 8000
)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Write-Host "Jarvis server: checking the speech model..." -ForegroundColor Cyan
& uv run --no-sync python (Join-Path $PSScriptRoot 'whisper_fetch.py')
Write-Host "Starting the Jarvis server. The first start can take a minute or two, please wait." -ForegroundColor Cyan
& uv run --no-sync jarvis serve --engine $Engine --model $Model --port $Port --agent orchestrator
