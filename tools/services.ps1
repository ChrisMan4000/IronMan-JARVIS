# Jarvis services supervisor: runs the helper programs hidden in ONE terminal tab (started by start-jarvis.ps1) and restarts any that stop.
# Services: helper 8765 (hwstats.py), HUD web server 5173 (Vite), wake word 8766 (only if set up), backup watcher (only if present),
# LAN gateway 8443 (only after tools\setup-remote-access.ps1), Qwen live voice 8767 (only if installed).
# It prints a "Running now" list (servers, models, speech engines) when all is up and again whenever something changes. Logs: %USERPROFILE%\.openjarvis\logs (one .out.log and .err.log per service).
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
if (Test-Path $voicePy) { $services += @{ Name = 'qwen-voice-8767'; File = $voicePy; Arguments = '-m jarvis_voice.hud_server'; Folder = "$root\tools\voice-engine" } }   # optional live voice (NVIDIA), only after tools\voice-engine\install.ps1
$gwDir = Join-Path $JarvisConfigDir 'gateway'
if (Test-Path (Join-Path $gwDir 'auth.json')) {   # optional LAN/phone gateway, only after a password was set
  if ((Test-Path (Join-Path $gwDir 'cert.pem')) -and (Test-Path (Join-Path $gwDir 'key.pem'))) { $services += @{ Name = 'gateway-8443'; File = 'uv'; Arguments = 'run --no-sync python tools\gateway.py'; Folder = $root } }
  else { Write-Host "gateway-8443 not started: the certificate (cert.pem / key.pem) is missing in $gwDir. Run tools\setup-remote-access.ps1 once." -ForegroundColor Yellow }
}
$services = @($services | ForEach-Object { $_.Process = $null; $_.Fails = 0; $_.Since = Get-Date; $_.GaveUp = $false; $_.LastError = ''; [pscustomobject]$_ })

# 2026-12-17: "Running now" list in this window: every program, server and model of Jarvis, and the speech engines.
# Drawn at once and redrawn IN PLACE whenever something changes (checked every 10 s, at once after a restart). Nothing else is printed.
$statusTop = $null; $statusRows = 0; $statusLast = ''; $statusNext = Get-Date
function Get-JarvisStatus {
  $cfgText = ''; try { $cfgText = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'config.toml')) } catch { $cfgText = '' }
  $sp = (Get-SpeechBlock $cfgText).Groups[1].Value
  $val = { param($k) [regex]::Match($sp, '(?m)^[ \t]*' + $k + '[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value }
  $hud = $null; try { $hud = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'hud-settings.json')) | ConvertFrom-Json } catch { $hud = $null }
  $srvUp = $false; try { Invoke-RestMethod "http://127.0.0.1:$JarvisServerPort/health" -TimeoutSec 2 | Out-Null; $srvUp = $true } catch { $srvUp = $false }
  $sh = $null; if ($srvUp) { try { $sh = Invoke-RestMethod "http://127.0.0.1:$JarvisServerPort/v1/speech/health" -TimeoutSec 5 } catch { $sh = $null } }
  $liveWanted = [bool]($voicePy -and (Test-Path $voicePy))
  $live = $null; if ($liveWanted) { try { $live = Invoke-RestMethod 'http://127.0.0.1:8767/status' -TimeoutSec 2 } catch { $live = $null } }
  $lmModel = $null; $lmUp = $false
  try {
    $d = (Invoke-RestMethod "http://127.0.0.1:$JarvisLmStudioPort/api/v0/models" -TimeoutSec 2).data; $lmUp = $true
    $lmModel = @($d | Where-Object { $_.state -eq 'loaded' } | ForEach-Object { if ($_.loaded_context_length) { "$($_.id) (context $($_.loaded_context_length))" } else { $_.id } }) -join ', '
  } catch { $lmUp = $false }
  $lines = @()
  $lines += '  {0,-20} {1}' -f 'Jarvis server 8000', $(if ($srvUp) { 'running (own tab "Jarvis Server")' } else { 'starting / not running' })
  $lines += '  {0,-20} {1}' -f 'LM Studio 1234', $(if (-not $lmUp) { 'not running' } elseif ($lmModel) { 'running, model ' + $lmModel } else { 'running, no model loaded' })
  foreach ($s in $services) {
    $st = if ($s.GaveUp) { "STOPPED, keeps failing: $($s.LastError) (logs\$($s.Name).err.log)" } elseif ($s.Process -and -not $s.Process.HasExited) { 'running' } else { 'restarting' }
    if ($st -eq 'running' -and $s.Fails -gt 0 -and $s.LastError) { $st = "running (restarted; last error: $($s.LastError))" }
    if ($s.Name -eq 'qwen-voice-8767' -and $st -eq 'running') { $st = if ($live) { "running, $($live.status), voice $($live.voice)" } else { 'running, loading' } }
    if ($s.Name -eq 'vite-5173' -and $st -eq 'running') { $st = 'running (HUD: http://localhost:5173/hud.html)' }
    $lines += '  {0,-20} {1}' -f $s.Name, $st
  }
  $dev = & $val 'device'; $where = if ($dev -eq 'cuda') { 'graphics card' } else { 'processor' }
  $tts = & $val 'tts_backend'; $vid = & $val 'voice_id'
  $ttsTxt = switch ($tts) { 'chatterbox' { 'Chatterbox ' + $(if ($hud -and $hud.tts_model) { $hud.tts_model } else { 'v3' }) } 'kokoro' { 'Kokoro' } default { $tts } }
  $voiceName = if ($hud -and $hud.voice) { Split-Path ([string]$hud.voice) -Leaf } elseif ($vid) { Split-Path $vid -Leaf } else { 'built-in voice' }
  $useLive = $liveWanted -and (-not $hud -or $null -eq $hud.qv -or [bool]$hud.qv)
  $lines += 'Speech engines:'
  $sttState = if (-not $sh) { 'server not up yet' } elseif ($sh.available) { 'loaded' } else { 'NOT ready: ' + $sh.reason }
  $lines += '  {0,-20} Whisper {1} on the {2} ({3}) - {4}' -f 'Speech recognition', (& $val 'model'), $where, (& $val 'compute_type'), $sttState
  $ttsState = if (-not $sh) { 'server not up yet' } elseif ($sh.tts_loaded) { 'loaded' } elseif ($useLive) { 'not loaded (the HUD uses the live voice)' } else { 'not loaded yet (loads with the first answer)' }
  if ($tts -eq 'none') { $lines += '  {0,-20} none (chosen in the installer: only the Qwen live voice speaks)' -f 'Server voice' }
  else { $lines += '  {0,-20} {1}, voice {2} - {3}' -f 'Server voice', $ttsTxt, $voiceName, $ttsState }
  if ($liveWanted) {
    $lc = ''; try { $lc = [System.IO.File]::ReadAllText((Join-Path $root 'tools\voice-engine\config.toml')) } catch { $lc = '' }
    $lstt = [regex]::Match($lc, '(?ms)^\[stt\].*?^model[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
    $liveState = if ($live) { "$($live.status), voice $($live.voice), own Whisper $lstt on the graphics card" } else { 'not up yet' }
    $lines += '  {0,-20} {1}' -f 'Live voice (Qwen)', $liveState
  }
  $lines += '  {0,-20} {1}  (HUD settings: VOICE > ENGINE)' -f 'The HUD speaks with', $(if ($useLive) { 'QWEN LIVE' } else { $ttsTxt })
  $ready = $srvUp -and $sh -and (-not $liveWanted -or ($live -and $live.status -eq 'ready'))
  return [pscustomobject]@{ Lines = $lines; Ready = $ready }
}
function Write-StatusLine([string]$Line) {
  # "running", "ready" and "loaded" in green; STOPPED / NOT ready / not running / not up yet in yellow; the rest gray
  $parts = [regex]::Split($Line, '(STOPPED|NOT ready|not running|not up yet|not loaded|(?<![A-Za-z])(?:running|ready|loaded)(?![A-Za-z]))')
  foreach ($p in $parts) {
    if ($p -eq '') { continue }
    $c = if ($p -cmatch '^(running|ready|loaded)$') { 'Green' } elseif ($p -match '^(STOPPED|NOT ready|not running|not up yet)$') { 'Yellow' } else { 'Gray' }
    Write-Host $p -NoNewline -ForegroundColor $c
  }
  Write-Host ''
}

function Show-JarvisStatus {
  # prints the list when it is first complete; after that the SAME block is redrawn in place when a line changed
  # (2026-12-17: it was printed again below each time). Printed anew only if it no longer fits where it was.
  $st = Get-JarvisStatus
  $text = $st.Lines -join "`n"
  if ($text -eq $script:statusLast) { return }
  $script:statusLast = $text
  $rows = @(("Running now (updated {0:HH:mm}):" -f (Get-Date))) + $st.Lines
  $w = 120; try { $w = [Math]::Max(40, [Console]::BufferWidth - 1) } catch { $w = 120 }
  $inPlace = $false
  try {
    $top = $script:statusTop
    $inPlace = ($null -ne $top) -and ($rows.Count -le $script:statusRows) -and ($top -ge 0) -and ($top + $script:statusRows -le [Console]::CursorTop)
  } catch { $inPlace = $false }
  if ($inPlace) {
    $back = [Console]::CursorTop; $backLeft = [Console]::CursorLeft
    [Console]::SetCursorPosition(0, $script:statusTop)
  } else {
    # the list got longer than the space it had: start the window afresh instead of printing a second list below
    if ($null -ne $script:statusTop) { try { Clear-Host } catch { $null = $_ }; Write-Host $statusHeader -ForegroundColor Cyan }
    Write-Host ''
    try { $script:statusTop = [Console]::CursorTop } catch { $script:statusTop = $null }
    $script:statusRows = $rows.Count
  }
  for ($i = 0; $i -lt $script:statusRows; $i++) {
    $l = if ($i -lt $rows.Count) { [string]$rows[$i] } else { '' }
    if ($l.Length -gt $w) { $l = $l.Substring(0, $w) }
    if ($i -eq 0 -or $l -eq 'Speech engines:') { Write-Host $l.PadRight($w) -ForegroundColor Cyan; continue }
    Write-StatusLine $l.PadRight($w)
  }
  if ($inPlace) { [Console]::SetCursorPosition($backLeft, $back) } else { Write-Host '' }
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
  Write-JarvisLog ("services: {0} started, PID {1}" -f $Service.Name, $Service.Process.Id)   # 2026-12-17: not printed, the "Running now" list shows it
}

Stop-JarvisHelper
foreach ($s in $services) { Start-JarvisHelper $s }
if ($WhatIfPreference) { exit 0 }
$statusHeader = "Jarvis services. This list updates itself. Ctrl+C stops them all."
Write-Host $statusHeader -ForegroundColor Cyan
$statusNext = Get-Date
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
      # 2026-12-17: shown in the list (its line), not as new lines below it; the full text goes to scripts.log
      $s.LastError = $why
      if ($s.Fails -ge 3) {
        $s.GaveUp = $true
        Write-JarvisLog "services: $($s.Name) keeps stopping (exit $($s.Process.ExitCode)), not restarted again. Last error: $why"
        $statusNext = Get-Date
        continue
      }
      Write-JarvisLog "services: $($s.Name) stopped (exit $($s.Process.ExitCode)), restarting. Last error: $why"
      Start-JarvisHelper $s
      $statusNext = Get-Date
    }
    if ((Get-Date) -ge $statusNext) { $statusNext = (Get-Date).AddSeconds(10); try { Show-JarvisStatus } catch { Write-JarvisLog "status list failed: $($_.Exception.Message)" } }
  }
} finally {
  Stop-JarvisHelper
  Write-Host "All stopped."
}
