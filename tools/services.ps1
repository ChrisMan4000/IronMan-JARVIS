# Jarvis services supervisor: runs the helper programs hidden in ONE terminal tab (started by start-jarvis.ps1) and restarts any that stop.
# Services: helper 8765 (hwstats.py), HUD web server 5173 (Vite), wake word 8766 (only if set up), backup watcher (only if present),
# LAN gateway 8443 (only after tools\setup-remote-access.ps1). Logs: %USERPROFILE%\.openjarvis\logs (one .out.log and .err.log per service).
# Stop everything with tools\stop-jarvis.ps1. Try it without starting anything: powershell -File tools\services.ps1 -WhatIf
[CmdletBinding(SupportsShouldProcess = $true)]
param()
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
$root = Split-Path $PSScriptRoot -Parent
$log = Join-Path $JarvisConfigDir 'logs'
New-Item -ItemType Directory -Force $log | Out-Null
# keep the console quiet: harmless library warnings are not shown (full errors still go to the log files)
$env:PYTHONWARNINGS = 'ignore'
$env:HF_HUB_VERBOSITY = 'error'

# one entry per helper program: name (also the log file name), program, arguments, working folder
$services = @()
if (Test-Path "$root\tools\backup-watch.ps1") { $services += @{ Name = 'backup'; File = 'powershell.exe'; Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$root\tools\backup-watch.ps1`""; Folder = $root } }   # optional personal backup, not in the public repo
$services += @{ Name = 'helper-8765'; File = 'uv'; Arguments = 'run --no-sync python tools\hwstats.py'; Folder = $root }
$wakePy = "$root\tools\npu\.venv\Scripts\python.exe"
if (Test-WakeWordReady "$root\tools\npu") { $services += @{ Name = 'wake-8766'; File = $wakePy; Arguments = 'wake_service.py'; Folder = "$root\tools\npu" } }
$services += @{ Name = 'vite-5173'; File = 'cmd.exe'; Arguments = '/c npm run dev'; Folder = "$root\frontend" }
$voicePy = "$root\tools\voice-engine\.venv\Scripts\python.exe"
if (Test-Path $voicePy) { $services += @{ Name = 'voice-8767'; File = $voicePy; Arguments = '-m jarvis_voice.hud_server'; Folder = "$root\tools\voice-engine" } }   # optional live voice (NVIDIA), only after tools\voice-engine\install.ps1
$gwDir = Join-Path $JarvisConfigDir 'gateway'
if (Test-Path (Join-Path $gwDir 'auth.json')) {   # optional LAN/phone gateway, only after a password was set
  if ((Test-Path (Join-Path $gwDir 'cert.pem')) -and (Test-Path (Join-Path $gwDir 'key.pem'))) { $services += @{ Name = 'gateway-8443'; File = 'uv'; Arguments = 'run --no-sync python tools\gateway.py'; Folder = $root } }
  else { Write-Host "gateway-8443 not started: the certificate (cert.pem / key.pem) is missing in $gwDir. Run tools\setup-remote-access.ps1 once." -ForegroundColor Yellow }
}
$services = @($services | ForEach-Object { $_.Process = $null; $_.Fails = 0; $_.Since = Get-Date; $_.GaveUp = $false; [pscustomobject]$_ })

# 2026-12-17: which speech engines run, shown once in this window when they are up (the Services tab is the place people look)
$speechShown = $false; $speechUntil = (Get-Date).AddMinutes(15)
function Show-SpeechEngine {
  $cfgText = ''; try { $cfgText = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'config.toml')) } catch { $cfgText = '' }
  $sp = (Get-SpeechBlock $cfgText).Groups[1].Value
  $val = { param($k) [regex]::Match($sp, '(?m)^[ \t]*' + $k + '[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value }
  $hud = $null; try { $hud = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'hud-settings.json')) | ConvertFrom-Json } catch { $hud = $null }
  $srv = $null; try { $srv = Invoke-RestMethod "http://127.0.0.1:$JarvisServerPort/v1/speech/health" -TimeoutSec 2 } catch { $srv = $null }
  $live = $null; if ($voicePy -and (Test-Path $voicePy)) { try { $live = Invoke-RestMethod 'http://127.0.0.1:8767/status' -TimeoutSec 2 } catch { $live = $null } }
  $liveWanted = [bool]($voicePy -and (Test-Path $voicePy))
  if (-not $srv -or ($liveWanted -and (-not $live -or $live.status -ne 'ready'))) { return $false }   # not all up yet: try again in 5 s
  $dev = & $val 'device'; $where = if ($dev -eq 'cuda') { 'graphics card' } else { 'processor' }
  $tts = & $val 'tts_backend'; $vid = & $val 'voice_id'
  $ttsTxt = switch ($tts) { 'chatterbox' { 'Chatterbox ' + $(if ($hud -and $hud.tts_model) { $hud.tts_model } else { 'v3' }) } 'kokoro' { 'Kokoro' } default { $tts } }
  $voiceName = if ($hud -and $hud.voice) { Split-Path ([string]$hud.voice) -Leaf } elseif ($vid) { Split-Path $vid -Leaf } else { 'built-in voice' }
  Write-Host ''
  Write-Host 'Speech engines:' -ForegroundColor Cyan
  Write-Host ("  Speech recognition : Whisper {0} on the {1} ({2})" -f (& $val 'model'), $where, (& $val 'compute_type'))
  Write-Host ("  Voice (server)     : {0}, voice {1}  -  {2}" -f $ttsTxt, $voiceName, $(if ($srv.available) { 'ready' } else { 'NOT ready: ' + $srv.reason }))
  if ($liveWanted) {
    $lc = ''; try { $lc = [System.IO.File]::ReadAllText((Join-Path $root 'tools\voice-engine\config.toml')) } catch { $lc = '' }
    $lstt = [regex]::Match($lc, '(?ms)^\[stt\].*?^model[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
    Write-Host ("  Live voice (Qwen)  : ready, voice {0}, own Whisper {1} on the graphics card" -f $live.voice, $lstt)
  }
  $useLive = $liveWanted -and (-not $hud -or $null -eq $hud.qv -or [bool]$hud.qv)
  Write-Host ("  The HUD speaks with: {0}  (HUD settings: VOICE > ENGINE)" -f $(if ($useLive) { 'QWEN LIVE' } else { $ttsTxt }))
  Write-Host ''
  return $true
}

function Stop-JarvisHelper {
  # ends what an earlier supervisor left running (by port and by command line); the Jarvis server has its own tab and is not touched
  [CmdletBinding(SupportsShouldProcess = $true)]
  param()
  $ids = @()
  $ids += Get-NetTCPConnection -LocalPort $JarvisHelperPorts -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }
  $ids += Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $JarvisHelperProcessPattern -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }
  foreach ($i in ($ids | Sort-Object -Unique)) { if ($PSCmdlet.ShouldProcess("process $i", 'Stop')) { taskkill /PID $i /T /F 2>&1 | Out-Null } }
}
function Start-JarvisHelper {
  [CmdletBinding(SupportsShouldProcess = $true)]
  param($Service)
  if (-not $PSCmdlet.ShouldProcess($Service.Name, 'Start')) { return }
  $Service.Process = Start-Process -FilePath $Service.File -ArgumentList $Service.Arguments -WorkingDirectory $Service.Folder -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput "$log\$($Service.Name).out.log" -RedirectStandardError "$log\$($Service.Name).err.log"
  $null = $Service.Process.Handle   # PowerShell 5 only keeps the exit code when the handle was opened right away (it showed "exit " before)
  $Service.Since = Get-Date
  Write-Host ("{0,-12} started, PID {1}" -f $Service.Name, $Service.Process.Id)
}

Stop-JarvisHelper
foreach ($s in $services) { Start-JarvisHelper $s }
if ($WhatIfPreference) { exit 0 }
Write-Host "All started. Ctrl+C stops them all."
try {
  while ($true) {
    Start-Sleep 5
    foreach ($s in $services) {
      if ($s.GaveUp -or -not $s.Process.HasExited) { continue }
      # a program that stops again within a minute counts as failing; after 3 of those it is not restarted (it was a restart every 5 s, forever)
      if (((Get-Date) - $s.Since).TotalSeconds -lt 60) { $s.Fails++ } else { $s.Fails = 0 }
      $why = ''
      $errLog = "$log\$($s.Name).err.log"
      if (Test-Path $errLog) { $why = (@(Get-Content $errLog -Tail 40 -ErrorAction SilentlyContinue | Where-Object { $_ -match '\w' -and $_ -notmatch '^\s+(File|\^|~)' }) | Select-Object -Last 1) }
      if ($s.Fails -ge 3) {
        $s.GaveUp = $true
        Write-Host "$($s.Name) keeps stopping (exit $($s.Process.ExitCode)), not restarted again. Last error: $why" -ForegroundColor Red
        Write-Host "  Full log: $errLog" -ForegroundColor Red
        continue
      }
      Write-Host "$($s.Name) stopped (exit $($s.Process.ExitCode)), restarting$(if ($why) { '. Last error: ' + $why })" -ForegroundColor Yellow
      Start-JarvisHelper $s
    }
    if (-not $speechShown -and (Get-Date) -lt $speechUntil) { try { $speechShown = Show-SpeechEngine } catch { $speechShown = $true; Write-JarvisLog "speech summary failed: $($_.Exception.Message)" } }
  }
} finally {
  Stop-JarvisHelper
  Write-Host "All stopped."
}
