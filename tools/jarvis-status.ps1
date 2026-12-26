# The "RUNNING NOW" list in the Jarvis Services window: every program, server and model of Jarvis in a box, with the graphics memory of each.
# Used by services.ps1 in three steps: Get-JarvisProbe asks everything, Get-JarvisStatus turns the answers into rows, Show-JarvisStatus draws them.
# The box is redrawn IN PLACE at every check; the time in its title is the last check. Nothing else is printed.
# Dot-source it; it loads jarvis-settings.ps1 (and with it jarvis-common.ps1) itself and only defines constants and functions.
. (Join-Path $PSScriptRoot 'jarvis-settings.ps1')

# Box signs as numbers: Windows PowerShell 5 reads this file as ANSI.
$script:BoxSign = @{
  H = [string][char]0x2500; V = [string][char]0x2502                                # lines
  TL = [string][char]0x256D; TR = [string][char]0x256E                              # corners
  BL = [string][char]0x2570; BR = [string][char]0x256F
  ML = [string][char]0x251C; MR = [string][char]0x2524                              # branches at the sides
  Dot = [string][char]0x25CF; Full = [string][char]0x2588; Empty = [string][char]0x2591; None = [string][char]0x2013
}
# the colors of the HUD as terminal codes (red;green;blue)
$script:BoxColor = @{ Off = "$([char]27)[0m" }
@{ Line = '30;105;135'; Name = '60;190;235'; Text = '190;215;225'; Head = '235;160;95'; Good = '143;230;184'; Bad = '255;154;61'; Dim = '95;130;145' }.GetEnumerator() |
  ForEach-Object { $BoxColor[$_.Key] = "$([char]27)[38;2;$($_.Value)m" }

function Get-StatusHeader {
  # the line above the box
  return "$($BoxColor.Name)J.A.R.V.I.S. SERVICES$($BoxColor.Dim)  updates itself, Ctrl+C stops them all$($BoxColor.Off)"
}

function Get-VoiceLabel([string]$Id) {
  # 'qwen_deep_voice' as 'Deep Voice'
  return (Get-Culture).TextInfo.ToTitleCase(($Id -replace '^(qwen|clip)_', '' -replace '_', ' '))
}

function Format-Memory($Mb) {
  # MB as GB, a dash for none or next to nothing
  if ($null -eq $Mb -or $Mb -lt 50) { return $BoxSign.None }
  return [string]::Format([cultureinfo]::InvariantCulture, '{0:0.0} GB', ($Mb / 1000))
}

function Get-GpuUse {
  [OutputType([pscustomobject])]
  param()
  # graphics memory in MB: per process id, plus used / total of the NVIDIA card ($null without one)
  $use = [pscustomobject]@{ Pids = @{}; Used = $null; Total = $null }
  $counters = Invoke-Probe { Get-CimInstance -Query 'SELECT Name,DedicatedUsage FROM Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory' -ErrorAction Stop }
  foreach ($r in $counters) {
    if ($r.Name -match '^pid_(\d+)_') { $use.Pids[[int]$Matches[1]] += $r.DedicatedUsage / 1MB }
  }
  $smi = Find-NvidiaSmi
  if ($smi) {
    $m = @(((& $smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits 2>$null) | Select-Object -First 1) -split ',')
    if ($m.Count -eq 2) { $use.Used = [double]$m[0]; $use.Total = [double]$m[1] }
  }
  return $use
}

function Invoke-Probe([scriptblock]$Ask) {
  # The answer, or $null when a program is not running or a file is missing: normal here, the list then shows that part as off.
  try { return (& $Ask) } catch { return $null }
}

function Get-JarvisProbe {
  [OutputType([pscustomobject])]
  param([string]$Repo, [pscustomobject[]]$Service)
  # What runs right now, without any wording: the helpers (Service: the list of services.ps1), settings, the answers of the servers and the graphics memory (MB) of each part.
  $server = "http://127.0.0.1:$JarvisServerPort"
  $probe = @{
    Services = $Service
    Config = "$(Invoke-Probe { [System.IO.File]::ReadAllText($JarvisConfigFile) })"
    LiveConfig = "$(Invoke-Probe { [System.IO.File]::ReadAllText((Join-Path $Repo 'tools\voice-engine\config.toml')) })"
    Hud = Invoke-Probe { [System.IO.File]::ReadAllText($JarvisHudSettingsFile) | ConvertFrom-Json }
    ServerUp = [bool](Invoke-Probe { Invoke-RestMethod "$server/health" -TimeoutSec 2 | Out-Null; $true })
    Speech = $null      # /v1/speech/health of the Jarvis server
    LiveInstalled = Test-LiveVoiceReady (Join-Path $Repo 'tools\voice-engine')
    Live = $null        # /status of the live voice
    UsesCloud = Test-CloudEngine; LmUp = $false; LmModels = @()
    FanUp = [bool](Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue)
    FanInstalled = Test-Path (Join-Path $JarvisFanFolder 'LibreHardwareMonitor.exe')
    Gpu = Get-GpuUse
    PortMb = @{}; LmMb = $null; FanMb = $null
  }
  if ($probe.ServerUp) { $probe.Speech = Invoke-Probe { Invoke-RestMethod "$server/v1/speech/health" -TimeoutSec 5 } }
  if ($probe.LiveInstalled) { $probe.Live = Invoke-Probe { Invoke-RestMethod "http://127.0.0.1:$JarvisLiveVoicePort/status" -TimeoutSec 2 } }
  try { $probe.LmModels = @(Select-LoadedModel @(Get-LmStudioModel -TimeoutSec 2)); $probe.LmUp = $true } catch { $probe.LmUp = $false }

  $pidMb = $probe.Gpu.Pids
  Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $probe.PortMb[[int]$_.LocalPort] = $pidMb[[int]$_.OwningProcess] }
  $mbOf = { param($names) (Get-Process -Name $names -ErrorAction SilentlyContinue | ForEach-Object { $pidMb[$_.Id] } | Measure-Object -Sum).Sum }
  $probe.LmMb = & $mbOf @('LM Studio', 'llama-server', 'lms')
  $probe.FanMb = & $mbOf @('LibreHardwareMonitor')
  return [pscustomobject]$probe
}

function ConvertTo-StatusRow {
  # One row. Text: its first words get the color. Good: $true, $false (problem) or $null (waiting or off). Mb: graphics memory.
  param([string]$Name, [string]$Text, $Good, $Mb)
  return [pscustomobject]@{ Name = $Name; Text = $Text; Good = $Good; Mb = $Mb }
}

function Get-ServiceRow {
  # The row of a helper program by its Id in the service list, nothing when it is not set up. Detail is added while it runs well.
  param([pscustomobject]$Probe, [string]$Id, [string]$Label, [string]$Detail = '', [int]$Port = 0)
  $s = $Probe.Services | Where-Object { $_.Id -eq $Id } | Select-Object -First 1
  if (-not $s) { return }
  $good = $false
  if ($s.GaveUp) { $text = "STOPPED, keeps failing: $($s.LastError) (logs\$($s.Name).err.log)" }
  elseif (-not $s.Process -or $s.Process.HasExited) { $text = 'Restarting' }
  else {
    $good = $true
    if ($s.Fails -gt 0 -and $s.LastError) { $text = "Running (restarted; last error: $($s.LastError))" } else { $text = 'Running' + $Detail }
  }
  ConvertTo-StatusRow -Name $Label -Text $text -Good $good -Mb $Probe.PortMb[$Port]
}

function Get-MainRow([pscustomobject]$Probe) {
  # the servers and helper programs
  if ($Probe.ServerUp) { $text = 'Running'; $good = $true } else { $text = 'Starting / Not Running'; $good = $null }
  ConvertTo-StatusRow -Name "Jarvis Server $JarvisServerPort" -Text $text -Good $good -Mb $Probe.PortMb[[int]$JarvisServerPort]

  if (-not $Probe.UsesCloud) {
    $models = @($Probe.LmModels | ForEach-Object { if ($_.loaded_context_length) { "$($_.id) (context $($_.loaded_context_length))" } else { $_.id } }) -join ', '
    if (-not $Probe.LmUp) { $text = 'Not Running' } elseif ($models) { $text = "Running, Model $models" } else { $text = 'Running, No Model Loaded' }
    ConvertTo-StatusRow -Name "LM Studio $JarvisLmStudioPort" -Text $text -Good $Probe.LmUp -Mb $Probe.LmMb
  }

  Get-ServiceRow -Probe $Probe -Id 'hud' -Label "HUD Web Server $JarvisHudPort" -Detail ", http://localhost:$JarvisHudPort/hud.html (Ctrl+click)" -Port $JarvisHudPort
  Get-ServiceRow -Probe $Probe -Id 'helper' -Label "HUD Helper $JarvisStatsPort" -Detail ' (PC stats, smart home, search for the HUD)' -Port $JarvisStatsPort
  if ($Probe.FanUp -or $Probe.FanInstalled) {
    if ($Probe.FanUp) { $text = 'Running (fan speeds)' } else { $text = 'Not Running' }
    ConvertTo-StatusRow -Name 'Libre Hardware Monitor' -Text $text -Good $Probe.FanUp -Mb $Probe.FanMb
  }
  Get-ServiceRow -Probe $Probe -Id 'gateway' -Label "Phone Gateway $JarvisGatewayPort" -Port $JarvisGatewayPort
  Get-ServiceRow -Probe $Probe -Id 'backup' -Label 'Backup Watcher'
}

function Get-LiveVoiceRow([pscustomobject]$Probe) {
  # the live voice: one program with three models, the voice, Whisper and the mood reader
  $live = $Probe.Live
  $ready = [bool]($live -and $live.status -eq 'ready')
  $failed = [bool]($live -and "$($live.status)".StartsWith('error'))
  $allMb = $Probe.PortMb[$JarvisLiveVoicePort]; $voiceMb = $allMb; $whisperMb = $null; $moodMb = $null
  if ($ready -and $allMb -and $live.PSObject.Properties['torch_mb']) {
    $moodMb = $live.mood_mb
    $voiceMb = $live.torch_mb - $live.mood_mb
    $whisperMb = [Math]::Max(0, $allMb - $live.torch_mb)
  }
  $row = Get-ServiceRow -Probe $Probe -Id 'live-voice' -Label "Qwen Voice $JarvisLiveVoicePort" -Port $JarvisLiveVoicePort
  if ($row) {
    if ($row.Good -and $ready) { $row.Text = "Ready, Voice $(Get-VoiceLabel $live.voice)" }
    elseif ($row.Good -and $failed) { $row.Text = "Not Working: $($live.status -replace '^error:\s*')"; $row.Good = $false }
    elseif ($row.Good) { $row.Text = 'Loading'; $row.Good = $null }
    $row.Mb = $voiceMb
    $row
    if ($row.Good -eq $false) { $ready = $false; $failed = $true }   # Whisper and the mood reader run in the same program: a stopped one is not loading them
  }
  $size = [regex]::Match($Probe.LiveConfig, '(?ms)^\[stt\].*?^model[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
  if ($ready) { $text = 'Ready (in Qwen Voice)'; $good = $true } elseif ($failed) { $text = 'Not Working (see Qwen Voice)'; $good = $false } else { $text = 'Loading'; $good = $null }
  ConvertTo-StatusRow -Name "Whisper $size" -Text $text -Good $good -Mb $whisperMb

  $mood = if ($live -and $live.PSObject.Properties['mood']) { $live.mood } elseif (-not $Probe.Hud -or -not $Probe.Hud.qm) { 'off' } elseif ($failed) { 'stopped' } else { 'loading' }
  $mb = $null; $good = $null
  switch ($mood) {
    'ready' { $text = 'Ready (in Qwen Voice)'; $good = $true; $mb = $moodMb }
    'loading' { $text = 'Loading' }
    'stopped' { $text = 'Not Working (see Qwen Voice)'; $good = $false }
    'error' { $text = 'Not Working (reason: HUD Settings > Mood)'; $good = $false }
    default { $text = 'Off (HUD Settings > Mood)' }
  }
  ConvertTo-StatusRow -Name 'Emotion2Vec-Mood' -Text $text -Good $good -Mb $mb
}

function Get-ServerVoiceRow([pscustomobject]$Probe, [switch]$UseLive) {
  # Whisper and the voice of the Jarvis server; with the live voice they are only a stand-in
  $speech = $Probe.Speech; $hud = $Probe.Hud
  $backend = Get-SpeechValue $Probe.Config 'tts_backend'
  if (-not $UseLive -or $backend -ne 'none' -or ($speech -and $speech.stt_loaded)) {
    $good = $null
    if (-not $speech) { $text = 'Loading' }
    elseif ($speech.stt_loaded) { $text = 'Loaded (in Jarvis Server)'; $good = $true }
    elseif ($speech.available) { $text = 'Not Loaded (loads when used)' }
    else { $text = 'Not Working: ' + $speech.reason; $good = $false }
    ConvertTo-StatusRow -Name "Whisper $(Get-SpeechValue $Probe.Config 'model')" -Text $text -Good $good
  }
  if ($backend -eq 'none') { return }
  $label = switch ($backend) {
    'chatterbox' { if ($hud -and $hud.tts_model) { "Chatterbox $($hud.tts_model)" } else { 'Chatterbox v3' } }
    'kokoro' { 'Kokoro' }
    default { Get-VoiceLabel $backend }
  }
  $voiceId = Get-SpeechValue $Probe.Config 'voice_id'
  $voice = if ($hud -and $hud.voice) { Split-Path ([string]$hud.voice) -Leaf } elseif ($voiceId) { Split-Path $voiceId -Leaf } else { 'Built-in' }
  $good = $null
  if (-not $speech) { $text = 'Loading' }
  elseif ($speech.tts_loaded) { $text = 'Loaded'; $good = $true }
  elseif ($UseLive) { $text = 'Not Loaded (the HUD uses Qwen Voice)' }
  else { $text = 'Not Loaded (loads with the first answer)' }
  ConvertTo-StatusRow -Name $label -Text "$text, Voice $(Get-VoiceLabel $voice)" -Good $good
}

function Get-JarvisStatus {
  [OutputType([pscustomobject])]
  param([pscustomobject]$Probe)
  # the rows of the "Running Now" box, from what Get-JarvisProbe found
  $main = @(Get-MainRow $Probe)
  $useLive = $Probe.LiveInstalled -and (-not $Probe.Hud -or $null -eq $Probe.Hud.qv -or [bool]$Probe.Hud.qv)
  $voice = @(Get-ServiceRow -Probe $Probe -Id 'wake' -Label "Wake Word $JarvisWakePort" -Port $JarvisWakePort)
  if ($Probe.LiveInstalled) { $voice += @(Get-LiveVoiceRow $Probe) }
  $voice += @(Get-ServerVoiceRow -Probe $Probe -UseLive:$useLive)
  $gpu = $Probe.Gpu
  $other = if ($gpu.Used) { [Math]::Max(0, $gpu.Used - (@($main + $voice) | Measure-Object Mb -Sum).Sum) } else { $null }
  return [pscustomobject]@{ Main = $main; Voice = $voice; Used = $gpu.Used; Total = $gpu.Total; Other = $other }
}

# The parts of the box: every line is exactly Width signs wide.
$script:BoxNameWidth = 24
$script:BoxMemoryWidth = 8
function Format-BoxText([string]$Text, [int]$Length) {
  # cut with three dots or filled with spaces to exactly this length
  $plain = $Text -replace '\s+', ' '
  if ($plain.Length -le $Length) { return $plain.PadRight($Length) }
  return $plain.Substring(0, [Math]::Max(0, $Length - 1)) + [char]0x2026
}

function Format-BoxBar([int]$Width, [string]$Left, [string]$Right, [string]$Title, [string]$Note = '') {
  # a horizontal line between two corner signs, with a title and an optional note at its right end
  $fill = $Width - $Title.Length - 5
  $end = ''
  if ($Note) { $fill -= $Note.Length + 3; $end = " $($BoxColor.Dim)$Note$($BoxColor.Line) $($BoxSign.H)" }
  return "$($BoxColor.Line)$Left$($BoxSign.H) $($BoxColor.Head)$Title$($BoxColor.Line) $($BoxSign.H * $fill)$end$Right$($BoxColor.Off)"
}

function Format-BoxLine([string]$Content) {
  return "$($BoxColor.Line)$($BoxSign.V) $Content$($BoxColor.Line) $($BoxSign.V)$($BoxColor.Off)"
}

function Format-BoxRow([int]$Width, [pscustomobject]$Row) {
  # name, colored dot, state, graphics memory
  $textWidth = $Width - $BoxNameWidth - $BoxMemoryWidth - 8   # 8 = the frame, the dot and the gaps
  $color = if ($null -eq $Row.Good) { $BoxColor.Dim } elseif ($Row.Good) { $BoxColor.Good } else { $BoxColor.Bad }
  $name = Format-BoxText -Text $Row.Name -Length $BoxNameWidth
  $text = Format-BoxText -Text $Row.Text -Length $textWidth
  $memory = (Format-Memory $Row.Mb).PadLeft($BoxMemoryWidth)
  $stateLength = [regex]::Match($text, '^[^,(:]*').Length   # the state itself in color, the rest plain
  return Format-BoxLine "$($BoxColor.Name)$name$color$($BoxSign.Dot) $($text.Substring(0, $stateLength))$($BoxColor.Text)$($text.Substring($stateLength))  $($BoxColor.Name)$memory"
}

function Format-BoxGauge([int]$Width, [double]$Used, [double]$Total) {
  # the graphics memory of the whole card as a bar with its numbers
  $sum = [string]::Format([cultureinfo]::InvariantCulture, '{0:0.0} of {1:0.0} GB Used', ($Used / 1000), ($Total / 1000))
  $length = $Width - $sum.Length - 6
  $full = [int][Math]::Round($length * [Math]::Min(1.0, $Used / $Total))
  $color = if ($Used / $Total -gt 0.92) { $BoxColor.Bad } else { $BoxColor.Name }   # nearly full: the voice starts to stutter
  return Format-BoxLine "$color$($BoxSign.Full * $full)$($BoxColor.Line)$($BoxSign.Empty * ($length - $full))  $color$sum"
}

function Get-StatusBox([pscustomobject]$Status, [int]$Width, [string]$Time) {
  # the box as colored lines
  $memoryTitle = ''; if ($Status.Total) { $memoryTitle = 'GPU MEMORY' }
  Format-BoxBar -Width $Width -Left $BoxSign.TL -Right $BoxSign.TR -Title "RUNNING NOW (Updated $Time)" -Note $memoryTitle
  foreach ($row in $Status.Main) { Format-BoxRow -Width $Width -Row $row }
  if ($Status.Voice.Count) {
    Format-BoxBar -Width $Width -Left $BoxSign.ML -Right $BoxSign.MR -Title 'VOICE'
    foreach ($row in $Status.Voice) { Format-BoxRow -Width $Width -Row $row }
  }
  if ($Status.Total) {
    Format-BoxBar -Width $Width -Left $BoxSign.ML -Right $BoxSign.MR -Title 'GRAPHICS MEMORY'
    Format-BoxRow -Width $Width -Row (ConvertTo-StatusRow -Name 'Other Programs' -Text 'Windows, the browser with the HUD, ...' -Good $null -Mb $Status.Other)
    Format-BoxGauge -Width $Width -Used $Status.Used -Total $Status.Total
  }
  "$($BoxColor.Line)$($BoxSign.BL)$($BoxSign.H * ($Width - 2))$($BoxSign.BR)$($BoxColor.Off)"
}

function Show-JarvisStatus([pscustomobject]$Status, [hashtable]$Screen) {
  # Draws the box once and then over itself; if it got longer or the window was resized, the window starts afresh.
  # Screen: where the box was drawn last (Top), how big (Rows, Width) and its Text; kept up to date here.
  $width = 110   # without a real console window
  try { $width = [Math]::Max(70, [Math]::Min(116, [Console]::WindowWidth - 1)) } catch { Write-Verbose 'no console window' }
  $lines = @(Get-StatusBox -Status $Status -Width $width -Time (Get-Date -Format 'HH:mm'))
  $text = $lines -join "`n"
  if ($text -eq $Screen.Text) { return }
  $Screen.Text = $text
  $inPlace = $false
  try { $inPlace = ($null -ne $Screen.Top) -and ($Screen.Width -eq [Console]::WindowWidth) -and ($lines.Count -eq $Screen.Rows) -and ($Screen.Top + $Screen.Rows -le [Console]::CursorTop) } catch { $inPlace = $false }
  if ($inPlace) { [Console]::SetCursorPosition(0, $Screen.Top) }
  else {
    try { Clear-Host } catch { $null = $_ }
    Write-Host (Get-StatusHeader)
    Write-Host ''
    try { $Screen.Top = [Console]::CursorTop; $Screen.Width = [Console]::WindowWidth } catch { $Screen.Top = $null }
    $Screen.Rows = $lines.Count
  }
  Write-Host $text
}
