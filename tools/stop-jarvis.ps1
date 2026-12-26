# Stop Jarvis: stops the supervisor, services, server and LM Studio. Only programs that run from a Jarvis folder are ended
# (tools\jarvis-processes.ps1); another program on one of the ports is left alone and named. The browser is left open. The fan monitor (if installed) is stopped here too.
# Exit code 0 when everything stopped, 1 when a Jarvis port is still in use (the window then stays open so the message can be read).
param([switch]$KeepLmStudio)   # used by the uninstallers: LM Studio and its model are left alone, and a model download still running in the background is ended
. (Join-Path $PSScriptRoot 'jarvis-processes.ps1')
. (Join-Path $PSScriptRoot 'jarvis-window.ps1')
. (Join-Path $PSScriptRoot 'jarvis-models.ps1')
$Repo = Split-Path $PSScriptRoot -Parent
function Test-LmStudioStop([switch]$Keep) {
  # with an AI provider start-jarvis.ps1 did not start LM Studio; a background model download needs it to stay open
  return (-not $Keep -and -not (Test-CloudEngine) -and -not (Test-ModelDownloadActive))
}
$stopLmStudio = Test-LmStudioStop -Keep:$KeepLmStudio
Write-Host "Stopping Jarvis..."
if (-not $KeepLmStudio -and (Test-ModelDownloadActive)) { Write-Host "LM Studio stays open: a language model is still downloading. Close it yourself when it is done, or run Stop Jarvis again." -ForegroundColor Yellow }
# 1. supervisor first, so it cannot restart anything
foreach ($i in @(Get-JarvisProcessId -Root $Repo -Pattern 'services\.ps1')) { taskkill /PID $i /T /F 2>&1 | Out-Null }
# 2. by port (real python/node/uv children) and by command line (also closes the tabs)
$pattern = $JarvisProcessPattern
if ($KeepLmStudio) { $pattern += '|model-download\.ps1' }   # uninstaller only: Stop Jarvis leaves a running model download alone
foreach ($i in @(Get-JarvisProcessId -Root $Repo -Pattern $pattern -Port $JarvisServicePorts)) { taskkill /PID $i /T /F 2>&1 | Out-Null }
# 2a. delete the stale server PID record (a reused PID blocks the next start)
Remove-Item (Join-Path $JarvisConfigDir 'server.pid'), (Join-Path $JarvisConfigDir 'server.pid.identity.json') -ErrorAction SilentlyContinue
# 2b. fan monitor: LibreHardwareMonitor runs elevated, so it cannot be killed from here. Drop a flag file; its watcher (lhm-watch.ps1) sees it and ends LHM.
New-Item -ItemType File -Force -Path $JarvisFanStopFlag -ErrorAction SilentlyContinue | Out-Null
# 3. LM Studio (not when it is to be left alone): unload model, stop server, close app
$lms = Get-LmsCommand
if ($stopLmStudio) {
  if ($lms) {
    & $lms unload --all 2>&1 | Out-Null
    & $lms server stop 2>&1 | Out-Null
  }
  Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Stop-Process -Force
}
# 4. close only the Jarvis terminal window; other terminal windows are left alone
Import-JarvisWindowApi
$handleFile = Join-Path $JarvisConfigDir 'terminal-hwnd.txt'
$windows = @(Get-JarvisWindow -Title "Jarvis Server $JarvisServerPort", 'Jarvis Services' -HandleFile $handleFile)
Remove-Item $handleFile -ErrorAction SilentlyContinue
Close-JarvisWindow -Window $windows -TerminalWindow @(Get-TerminalWindow)
Start-Sleep 3
$check = @($JarvisServicePorts)
if ($stopLmStudio) { $check += $JarvisLmStudioPort }
$left = @(Get-PortUse $check)
if ($left.Count -eq 0) { Write-Host "Jarvis stopped."; Start-Sleep 3; exit 0 }   # exit code 0: Windows Terminal closes the window by itself
Write-Host ("Still listening: " + ($left -join ', ') + ". Close the programs on these ports or restart the PC.") -ForegroundColor Yellow
Start-Sleep 10
exit 1
