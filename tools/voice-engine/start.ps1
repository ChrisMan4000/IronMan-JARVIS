# .\start.ps1            talk with the microphone
# .\start.ps1 -Type      type instead of talk (Enter while JARVIS speaks = interrupt)
# .\start.ps1 -Sapi      Windows voice instead of Qwen3-TTS (quick loop test, no download)
# .\start.ps1 -ListDevices   show mic / speaker numbers for config.toml
param([switch]$Type, [switch]$Sapi, [switch]$ListDevices)
. (Join-Path $PSScriptRoot '..\jarvis-models.ps1')
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { Write-Host 'Run .\install.ps1 first.' -ForegroundColor Red; exit 1 }
$a = @('-m', 'jarvis_voice.main')
if ($ListDevices) { & $py @a --list-devices; exit }
# LM Studio: start app + server and load the Jarvis model if needed
function Test-LmStudioServer { try { Get-LmStudioModel -TimeoutSec 3 | Out-Null; return $true } catch { return $false } }
if (-not (Test-LmStudioServer)) {
  Write-Host 'Starting LM Studio...' -ForegroundColor Cyan
  $app = Get-LmStudioApp
  if ($app -and -not (Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue)) { Show-LmStudioWindow -App $app -WaitSeconds 8 }
  $lms = Get-LmsCommand   # a fresh LM Studio creates it at its first start
  if ($lms) { & $lms server start | Out-Null }
  for ($i = 0; $i -lt 30 -and -not (Test-LmStudioServer); $i++) { Start-Sleep -Seconds 1 }
}
if (-not (Test-LmStudioServer)) { Write-Host "LM Studio server did not start on port $JarvisLmStudioPort. Open LM Studio > Developer > Start Server." -ForegroundColor Red; exit 1 }
if (-not (Get-LoadedModel)) {
  $lms = Get-LmsCommand
  $m = Get-SavedModel
  if ($m -and -not (Test-ModelId $m)) { Write-Host "The saved model name has unexpected characters, not used: $m" -ForegroundColor Yellow }
  elseif ($m -and $lms) {
    Write-Host "Loading $m ..." -ForegroundColor Cyan
    Import-LanguageModel -Lms $lms -Model $m
    if ($LASTEXITCODE -ne 0) { Write-Host "$m could not be loaded (code $LASTEXITCODE). Load a model in LM Studio." -ForegroundColor Yellow }
  }
}
if ($Type) { $a += '--type' }
if ($Sapi) { $a += '--sapi' }
& $py @a
