# .\start.ps1            talk with the microphone
# .\start.ps1 -Type      type instead of talk (Enter while JARVIS speaks = interrupt)
# .\start.ps1 -Sapi      Windows voice instead of Qwen3-TTS (quick loop test, no download)
# .\start.ps1 -ListDevices   show mic / speaker numbers for config.toml
param([switch]$Type, [switch]$Sapi, [switch]$ListDevices)
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { Write-Host 'Run .\install.ps1 first.' -ForegroundColor Red; exit 1 }
$a = @('-m', 'jarvis_voice.main')
if ($ListDevices) { & $py @a --list-devices; exit }
# LM Studio: start app + server and load the Jarvis model if needed
function Test-Lms { try { (Invoke-RestMethod http://localhost:1234/v1/models -TimeoutSec 3).data } catch { $null } }
$lms = "$env:USERPROFILE\.lmstudio\bin\lms.exe"
$app = "$env:LOCALAPPDATA\Programs\LM Studio\LM Studio.exe"
if ($null -eq (Test-Lms)) {
  Write-Host 'Starting LM Studio...' -ForegroundColor Cyan
  if (-not (Get-Process 'LM Studio' -ea 0) -and (Test-Path $app)) { Start-Process $app; Start-Sleep 8 }
  if (Test-Path $lms) { & $lms server start | Out-Null }
  for ($i = 0; $i -lt 30 -and $null -eq (Test-Lms); $i++) { Start-Sleep 1 }
}
if ($null -eq (Test-Lms)) { Write-Host 'LM Studio server did not start on port 1234. Open LM Studio > Developer > Start Server.' -ForegroundColor Red; exit 1 }
if (-not ((Test-Lms) | Where-Object { $_.id -notmatch 'embed' })) {
  $m = Get-Content "$env:USERPROFILE\.openjarvis\jarvis-model.txt" -ea 0 | Select-Object -First 1
  if ($m -and (Test-Path $lms)) { Write-Host "Loading $m ..." -ForegroundColor Cyan; & $lms load $m -c 8192 -y }
}
if ($Type) { $a += '--type' }
if ($Sapi) { $a += '--sapi' }
& $py @a
