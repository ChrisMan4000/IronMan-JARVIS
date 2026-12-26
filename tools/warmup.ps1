# Warm-up requests (the first request to the model, the voice synthesis and the speech recognition are slow).
# Started hidden by start-jarvis.ps1 so the launcher can close at once.
param([string]$Model)
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
$server = "http://127.0.0.1:$JarvisServerPort"

# The HUD may have switched the model since the launcher started: warm up the model that is loaded now, never load a second one
# (nothing loaded = a switch is running, skip). A model LM Studio does not list runs at an AI provider and is used as it is.
try {
  $all = @(Get-LmStudioModel)
  if (@($all | ForEach-Object { $_.id }) -contains $Model) { $Model = [string](Select-LoadedModel $all | Select-Object -First 1).id }
} catch { Write-JarvisLog "warm-up: LM Studio model list not readable: $($_.Exception.Message)" }

if ($Model) {
  try {
    $chat = @{ model = $Model; max_tokens = 1; messages = @(@{ role = 'user'; content = 'Hi' }) } | ConvertTo-Json -Depth 5
    [void](Invoke-RestMethod -Method Post -Uri "$server/v1/chat/completions" -Body $chat -ContentType 'application/json' -TimeoutSec 180)
  } catch { Write-JarvisLog "chat warm-up failed: $($_.Exception.Message)" }
}

# The live voice engine (tools\voice-engine) has its own voice, so with it the server voice is only loaded when the HUD falls back to it.
if (-not (Test-LiveVoiceReady (Join-Path $PSScriptRoot 'voice-engine'))) {
  try {
    $spoken = Invoke-WebRequest -Method Post -Uri "$server/v1/speech/synthesize" -Body '{"text":"Ready."}' -ContentType 'application/json' -UseBasicParsing -TimeoutSec 180
    $wav = Join-Path $env:TEMP 'warm.wav'
    [System.IO.File]::WriteAllBytes($wav, $spoken.Content)
    [void](curl.exe -s -X POST "$server/v1/speech/transcribe" -F "file=@$wav")
  } catch { Write-JarvisLog "voice warm-up failed: $($_.Exception.Message)" }
}
