# Jarvis services supervisor: runs the helper programs hidden in ONE terminal tab (started by start-jarvis.ps1) and restarts any that stop.
# Services: helper 8765 (hwstats.py), HUD web server 5173 (Vite), wake word 8766 (only if set up), backup watcher (only if present),
# LAN gateway 8443 (only after tools\setup-remote-access.ps1), Qwen live voice 8767 (only if installed).
# It shows a "Running Now" list (servers, models, voice, graphics memory), checked every 10 s; the time in its title is the last check. Logs: %USERPROFILE%\.openjarvis\logs (one .out.log and .err.log per service).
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

# 2026-12-17: "RUNNING NOW" list in this window: every program, server and model of Jarvis, since 2026-12-21 as a box with the graphics memory of each.
# Redrawn IN PLACE at every check (every 10 s, at once after a restart); the time in its title is the last check. Nothing else is printed.
# Box signs as numbers: Windows PowerShell 5 reads this file as ANSI.
$G = @{ H = [string][char]0x2500; V = [string][char]0x2502; TL = [string][char]0x256D; TR = [string][char]0x256E; BL = [string][char]0x2570; BR = [string][char]0x256F; ML = [string][char]0x251C; MR = [string][char]0x2524; Dot = [string][char]0x25CF; Full = [string][char]0x2588; Empty = [string][char]0x2591; None = [string][char]0x2013 }
$E = [string][char]27
$C = @{ Line = "$E[38;2;30;105;135m"; Name = "$E[38;2;60;190;235m"; Text = "$E[38;2;190;215;225m"; Head = "$E[38;2;235;160;95m"; Good = "$E[38;2;143;230;184m"; Bad = "$E[38;2;255;154;61m"; Dim = "$E[38;2;95;130;145m"; Off = "$E[0m" }   # HUD colors
$statusTop = $null; $statusRows = 0; $statusLast = ''; $statusNext = Get-Date

function Get-VoiceLabel([string]$Id) { (Get-Culture).TextInfo.ToTitleCase(($Id -replace '^(qwen|clip)_', '' -replace '_', ' ')) }
function Format-Memory($Mb) { if ($null -eq $Mb -or $Mb -lt 50) { $G.None } else { [string]::Format([cultureinfo]::InvariantCulture, '{0:0.0} GB', ($Mb / 1000)) } }

function Get-GpuUse {
  # graphics memory in MB: per process id, plus used / total of the NVIDIA card ($null without one)
  $use = @{ Pids = @{}; Used = $null; Total = $null }
  try {
    foreach ($r in Get-CimInstance -Query 'SELECT Name,DedicatedUsage FROM Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory' -ErrorAction Stop) {
      if ($r.Name -match '^pid_(\d+)_') { $use.Pids[[int]$matches[1]] += $r.DedicatedUsage / 1MB }
    }
  } catch { $null = $_ }
  if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    $m = @(((nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits 2>$null) | Select-Object -First 1) -split ',')
    if ($m.Count -eq 2) { $use.Used = [double]$m[0]; $use.Total = [double]$m[1] }
  }
  return $use
}

function Get-JarvisStatus {
  $cfgText = ''; try { $cfgText = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'config.toml')) } catch { $cfgText = '' }
  $sp = (Get-SpeechBlock $cfgText).Groups[1].Value
  $val = { param($k) [regex]::Match($sp, '(?m)^[ \t]*' + $k + '[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value }
  $hud = $null; try { $hud = [System.IO.File]::ReadAllText((Join-Path $JarvisConfigDir 'hud-settings.json')) | ConvertFrom-Json } catch { $hud = $null }
  $srvUp = $false; try { Invoke-RestMethod "http://127.0.0.1:$JarvisServerPort/health" -TimeoutSec 2 | Out-Null; $srvUp = $true } catch { $srvUp = $false }
  $sh = $null; if ($srvUp) { try { $sh = Invoke-RestMethod "http://127.0.0.1:$JarvisServerPort/v1/speech/health" -TimeoutSec 5 } catch { $sh = $null } }
  $liveWanted = [bool]($voicePy -and (Test-Path $voicePy))
  $live = $null; if ($liveWanted) { try { $live = Invoke-RestMethod 'http://127.0.0.1:8767/status' -TimeoutSec 2 } catch { $live = $null } }
  $liveReady = [bool]($live -and $live.status -eq 'ready')
  $lmModel = $null; $lmUp = $false
  try {
    $d = (Invoke-RestMethod "http://127.0.0.1:$JarvisLmStudioPort/api/v0/models" -TimeoutSec 2).data; $lmUp = $true
    $lmModel = @($d | Where-Object { $_.state -eq 'loaded' } | ForEach-Object { if ($_.loaded_context_length) { "$($_.id) (context $($_.loaded_context_length))" } else { $_.id } }) -join ', '
  } catch { $lmUp = $false }

  $gpu = Get-GpuUse
  $byPort = @{}; Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $byPort[[int]$_.LocalPort] = [int]$_.OwningProcess }
  $atPort = { param($p) if ($byPort.ContainsKey($p)) { $gpu.Pids[$byPort[$p]] } }
  $byName = { param($n) (Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object { $gpu.Pids[$_.Id] } | Measure-Object -Sum).Sum }

  # one row: name, state (its first words get the color), good = $true / $false (problem) / $null (waiting or off), graphics memory in MB
  $row = { param($n, $t, $good, $mb) [pscustomobject]@{ Name = $n; Text = $t; Good = $good; Mb = $mb } }
  $svc = @{}
  foreach ($s in $services) {
    $svc[$s.Name] = if ($s.GaveUp) { @{ T = "STOPPED, keeps failing: $($s.LastError) (logs\$($s.Name).err.log)"; G = $false } }
    elseif (-not ($s.Process -and -not $s.Process.HasExited)) { @{ T = 'Restarting'; G = $false } }
    elseif ($s.Fails -gt 0 -and $s.LastError) { @{ T = "Running (restarted; last error: $($s.LastError))"; G = $true } }
    else { @{ T = 'Running'; G = $true } }
  }
  $svcRow = { param($id, $label, $more, $port) if ($svc.ContainsKey($id)) { $x = $svc[$id]; & $row $label $(if ($x.T -eq 'Running') { $x.T + $more } else { $x.T }) $x.G (& $atPort $port) } }

  $main = @()
  $main += & $row "Jarvis Server $JarvisServerPort" $(if ($srvUp) { 'Running' } else { 'Starting / Not Running' }) $(if ($srvUp) { $true } else { $null }) (& $atPort ([int]$JarvisServerPort))
  $main += & $row "LM Studio $JarvisLmStudioPort" $(if (-not $lmUp) { 'Not Running' } elseif ($lmModel) { "Running, Model $lmModel" } else { 'Running, No Model Loaded' }) $lmUp (& $byName @('LM Studio', 'llama-server', 'lms'))
  $main += & $svcRow 'vite-5173' 'HUD Web Server 5173' ', http://localhost:5173/hud.html (Ctrl+click)' 5173
  $main += & $svcRow 'helper-8765' 'HUD Helper 8765' ' (PC stats, smart home, search for the HUD)' 8765
  $lhm = [bool](Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue)
  if ($lhm -or (Test-Path 'C:\Program Files\LibreHardwareMonitor\LibreHardwareMonitor.exe')) { $main += & $row 'Libre Hardware Monitor' $(if ($lhm) { 'Running (fan speeds)' } else { 'Not Running' }) $lhm (& $byName @('LibreHardwareMonitor')) }
  $main += & $svcRow 'gateway-8443' 'Phone Gateway 8443' '' 8443
  $main += & $svcRow 'backup' 'Backup Watcher' '' 0

  $useLive = $liveWanted -and (-not $hud -or $null -eq $hud.qv -or [bool]$hud.qv)
  $tts = & $val 'tts_backend'; $vid = & $val 'voice_id'
  $voice = @()
  $voice += & $svcRow 'wake-8766' 'Wake Word 8766' '' 8766
  if ($liveWanted) {   # one program with three models: the voice, Whisper and the mood reader
    $all = & $atPort 8767; $mbVoice = $all; $mbStt = $null; $mbMood = $null
    if ($liveReady -and $all -and $live.PSObject.Properties['torch_mb']) { $mbMood = $live.mood_mb; $mbVoice = $live.torch_mb - $live.mood_mb; $mbStt = [Math]::Max(0, $all - $live.torch_mb) }
    $q = & $svcRow 'qwen-voice-8767' 'Qwen Voice 8767' '' 8767
    if ($q) { if ($q.Good) { $q.Text = if ($liveReady) { "Ready, Voice $(Get-VoiceLabel $live.voice)" } else { 'Loading' }; if (-not $liveReady) { $q.Good = $null } }; $q.Mb = $mbVoice; $voice += $q }
    $lc = ''; try { $lc = [System.IO.File]::ReadAllText((Join-Path $root 'tools\voice-engine\config.toml')) } catch { $lc = '' }
    $stt = [regex]::Match($lc, '(?ms)^\[stt\].*?^model[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
    $voice += & $row "Whisper $stt" $(if ($liveReady) { 'Ready (in Qwen Voice)' } else { 'Loading' }) $(if ($liveReady) { $true } else { $null }) $mbStt
    $mood = if ($live -and $live.PSObject.Properties['mood']) { $live.mood } elseif ($hud -and $hud.qm) { 'loading' } else { 'off' }
    $voice += switch ($mood) {
      'ready' { & $row 'Emotion2Vec-Mood' 'Ready (in Qwen Voice)' $true $mbMood }
      'loading' { & $row 'Emotion2Vec-Mood' 'Loading' $null $null }
      'error' { & $row 'Emotion2Vec-Mood' 'Not Working (reason: HUD Settings > Mood)' $false $null }
      default { & $row 'Emotion2Vec-Mood' 'Off (HUD Settings > Mood)' $null $null }
    }
  }
  if (-not $useLive -or $tts -ne 'none' -or ($sh -and $sh.stt_loaded)) {   # the server's own ears, only a stand-in with the live voice
    $voice += & $row "Whisper $(& $val 'model')" $(if (-not $sh) { 'Loading' } elseif ($sh.stt_loaded) { 'Loaded (in Jarvis Server)' } elseif ($sh.available) { 'Not Loaded (loads when used)' } else { 'Not Working: ' + $sh.reason }) $(if ($sh -and $sh.stt_loaded) { $true } elseif ($sh -and -not $sh.available) { $false } else { $null }) $null
  }
  if ($tts -ne 'none') {
    $ttsTxt = switch ($tts) { 'chatterbox' { 'Chatterbox ' + $(if ($hud -and $hud.tts_model) { $hud.tts_model } else { 'v3' }) } 'kokoro' { 'Kokoro' } default { Get-VoiceLabel $tts } }
    $voiceName = if ($hud -and $hud.voice) { Split-Path ([string]$hud.voice) -Leaf } elseif ($vid) { Split-Path $vid -Leaf } else { 'Built-in' }
    $voice += & $row $ttsTxt ($(if (-not $sh) { 'Loading' } elseif ($sh.tts_loaded) { 'Loaded' } elseif ($useLive) { 'Not Loaded (the HUD uses Qwen Voice)' } else { 'Not Loaded (loads with the first answer)' }) + ', Voice ' + (Get-VoiceLabel $voiceName)) $(if ($sh -and $sh.tts_loaded) { $true } else { $null }) $null
  }
  $main = @($main | Where-Object { $_ }); $voice = @($voice | Where-Object { $_ })
  $other = if ($gpu.Used) { [Math]::Max(0, $gpu.Used - (@($main + $voice) | Measure-Object Mb -Sum).Sum) } else { $null }
  return [pscustomobject]@{ Main = $main; Voice = $voice; Used = $gpu.Used; Total = $gpu.Total; Other = $other }
}

function Get-StatusBox($Status, [int]$Width, [string]$Time) {
  # the box as colored lines; every line is exactly $Width signs wide
  $in = $Width - 4; $mem = 8; $name = 24; $text = $in - $name - $mem - 4
  $cut = { param($t, $n) $t = "$t" -replace '\s+', ' '; if ($t.Length -gt $n) { $t.Substring(0, [Math]::Max(0, $n - 1)) + [char]0x2026 } else { $t.PadRight($n) } }
  $bar = { param($l, $r, $title, $right)
    $fill = $Width - 2 - $title.Length - 3 - $(if ($right) { $right.Length + 3 } else { 0 })
    $C.Line + $l + $G.H + ' ' + $C.Head + $title + $C.Line + ' ' + $G.H * $fill + $(if ($right) { ' ' + $C.Dim + $right + $C.Line + ' ' + $G.H }) + $r + $C.Off }
  $line = { param($s) $C.Line + $G.V + ' ' + $s + $C.Line + ' ' + $G.V + $C.Off }
  $rowLine = { param($x)
    $col = if ($null -eq $x.Good) { $C.Dim } elseif ($x.Good) { $C.Good } else { $C.Bad }
    $t = & $cut $x.Text $text; $w = [regex]::Match($t, '^[^,(:]*').Length   # the state itself in color, the rest plain
    & $line ($C.Name + (& $cut $x.Name $name) + $col + $G.Dot + ' ' + $t.Substring(0, $w) + $C.Text + $t.Substring($w) + '  ' + $C.Name + (Format-Memory $x.Mb).PadLeft($mem)) }
  & $bar $G.TL $G.TR "RUNNING NOW (Updated $Time)" $(if ($Status.Total) { 'GPU MEMORY' })
  foreach ($x in $Status.Main) { & $rowLine $x }
  if ($Status.Voice.Count) { & $bar $G.ML $G.MR 'VOICE' ''; foreach ($x in $Status.Voice) { & $rowLine $x } }
  if ($Status.Total) {
    & $bar $G.ML $G.MR 'GRAPHICS MEMORY' ''
    & $rowLine ([pscustomobject]@{ Name = 'Other Programs'; Text = 'Windows, the browser with the HUD, ...'; Good = $null; Mb = $Status.Other })
    $sum = [string]::Format([cultureinfo]::InvariantCulture, '{0:0.0} of {1:0.0} GB Used', ($Status.Used / 1000), ($Status.Total / 1000))
    $len = $in - $sum.Length - 2; $n = [int][Math]::Round($len * [Math]::Min(1.0, $Status.Used / $Status.Total))
    $col = if ($Status.Used / $Status.Total -gt 0.92) { $C.Bad } else { $C.Name }   # nearly full: the voice starts to stutter
    & $line ($col + $G.Full * $n + $C.Line + $G.Empty * ($len - $n) + '  ' + $col + $sum)
  }
  $C.Line + $G.BL + $G.H * ($Width - 2) + $G.BR + $C.Off
}

function Show-JarvisStatus {
  # draws the box once and then over itself; if it got longer or the window was resized, the window starts afresh
  $st = Get-JarvisStatus
  $w = 110; try { $w = [Math]::Max(70, [Math]::Min(116, [Console]::WindowWidth - 1)) } catch { $w = 110 }
  $rows = @(Get-StatusBox $st $w (Get-Date -Format 'HH:mm'))
  $text = $rows -join "`n"
  if ($text -eq $script:statusLast) { return }
  $script:statusLast = $text
  $inPlace = $false
  try { $inPlace = ($null -ne $script:statusTop) -and ($script:statusWidth -eq [Console]::WindowWidth) -and ($rows.Count -eq $script:statusRows) -and ($script:statusTop + $script:statusRows -le [Console]::CursorTop) } catch { $inPlace = $false }
  if ($inPlace) { [Console]::SetCursorPosition(0, $script:statusTop) }
  else {
    try { Clear-Host } catch { $null = $_ }
    Write-Host $statusHeader
    Write-Host ''
    try { $script:statusTop = [Console]::CursorTop; $script:statusWidth = [Console]::WindowWidth } catch { $script:statusTop = $null }
    $script:statusRows = $rows.Count
  }
  Write-Host $text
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
  Write-JarvisLog ("services: {0} started, PID {1}" -f $Service.Name, $Service.Process.Id)   # 2026-12-17: not printed, the "Running Now" list shows it
}

Stop-JarvisHelper
foreach ($s in $services) { Start-JarvisHelper $s }
if ($WhatIfPreference) { exit 0 }
$statusHeader = "$($C.Name)J.A.R.V.I.S. SERVICES$($C.Dim)  updates itself, Ctrl+C stops them all$($C.Off)"
Write-Host $statusHeader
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
