# Jarvis services supervisor: runs the helper programs hidden in ONE terminal tab (started by start-jarvis.ps1) and restarts any that stop.
# Services: helper 8765 (hwstats.py), HUD web server 5173 (Vite), wake word 8766 (only if set up), backup watcher (only if present),
# LAN gateway 8443 (only after tools\setup-remote-access.ps1), Qwen live voice 8767 (only if installed).
# It shows a "Running Now" list (tools\jarvis-status.ps1), checked every 10 s; the time in its title is the last check. Logs: %USERPROFILE%\.openjarvis\logs (one .out.log and .err.log per service).
# Stop everything with tools\stop-jarvis.ps1. Try it without starting anything: powershell -File tools\services.ps1 -WhatIf
[CmdletBinding(SupportsShouldProcess = $true)]
param()
. (Join-Path $PSScriptRoot 'jarvis-processes.ps1')
. (Join-Path $PSScriptRoot 'jarvis-status.ps1')
$Repo = Split-Path $PSScriptRoot -Parent
$log = Join-Path $JarvisConfigDir 'logs'
New-Item -ItemType Directory -Force $log | Out-Null
# keep the console quiet: harmless library warnings are not shown (full errors still go to the log files)
$env:PYTHONWARNINGS = 'ignore'
$env:HF_HUB_VERBOSITY = 'error'

function Get-HelperService([string]$Repo, [string]$GatewayDir) {
  # The helper programs that are set up on this PC. Id: how tools\jarvis-status.ps1 finds them; Name: the name of the log files.
  if (Test-Path "$Repo\tools\backup-watch.ps1") {   # optional personal backup, not in the public repo
    @{ Id = 'backup'; Name = 'backup'; File = 'powershell.exe'; Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$Repo\tools\backup-watch.ps1`""; Folder = $Repo }
  }
  @{ Id = 'helper'; Name = "helper-$JarvisStatsPort"; File = 'uv'; Arguments = 'run --no-sync python tools\hwstats.py'; Folder = $Repo }
  if (Test-WakeWordReady "$Repo\tools\npu") {
    @{ Id = 'wake'; Name = "wake-$JarvisWakePort"; File = "$Repo\tools\npu\.venv\Scripts\python.exe"; Arguments = 'wake_service.py'; Folder = "$Repo\tools\npu" }
  }
  @{ Id = 'hud'; Name = "vite-$JarvisHudPort"; File = 'cmd.exe'; Arguments = '/c npm run dev'; Folder = "$Repo\frontend" }
  if (Test-LiveVoiceReady "$Repo\tools\voice-engine") {   # optional live voice (NVIDIA), only after tools\voice-engine\install.ps1
    @{ Id = 'live-voice'; Name = "qwen-voice-$JarvisLiveVoicePort"; File = "$Repo\tools\voice-engine\.venv\Scripts\python.exe"; Arguments = '-m jarvis_voice.hud_server'; Folder = "$Repo\tools\voice-engine" }
  }
  if (-not (Test-Path (Join-Path $GatewayDir 'auth.json'))) { return }   # optional LAN/phone gateway, only after a password was set
  $gateway = @{ Id = 'gateway'; Name = "gateway-$JarvisGatewayPort"; File = 'uv'; Arguments = 'run --no-sync python tools\gateway.py'; Folder = $Repo }
  if ((Test-Path (Join-Path $GatewayDir 'cert.pem')) -and (Test-Path (Join-Path $GatewayDir 'key.pem'))) { $gateway }
  else { Write-Host "$($gateway.Name) not started: the certificate (cert.pem / key.pem) is missing in $GatewayDir. Run tools\setup-remote-access.ps1 once." -ForegroundColor Yellow }
}

$services = @(Get-HelperService -Repo $Repo -GatewayDir $JarvisGatewayDir | ForEach-Object {
    $_.Process = $null       # the running program
    $_.Since = Get-Date      # its last start
    $_.Fails = 0             # quick failures in a row
    $_.GaveUp = $false       # keeps failing, not started again
    $_.LastError = ''
    [pscustomobject]$_
  })

$screen = @{ Top = $null; Rows = 0; Width = 0; Text = '' }   # what Show-JarvisStatus drew last
$statusNext = Get-Date                                      # when the next check is due

function Stop-JarvisHelper {
  # Ends the helpers this supervisor started and what an earlier one left running (from a Jarvis folder, by port and by command line).
  # The Jarvis server has its own tab and is not touched.
  [CmdletBinding(SupportsShouldProcess = $true)]
  param()
  $ids = @($services | Where-Object { $_.Process -and -not $_.Process.HasExited } | ForEach-Object { $_.Process.Id })
  $ids += @(Get-JarvisProcessId -Root $Repo -Pattern $JarvisHelperProcessPattern -Port $JarvisHelperPorts)
  foreach ($i in ($ids | Sort-Object -Unique)) { if ($PSCmdlet.ShouldProcess("process $i", 'Stop')) { taskkill /PID $i /T /F 2>&1 | Out-Null } }
}

function Start-JarvisHelper {
  # Starts one entry of $services. A program that cannot be started (not installed, not found) counts as stopped: Process is $null, LastError says why.
  [CmdletBinding(SupportsShouldProcess = $true)]
  param([pscustomobject]$Service)
  if (-not $PSCmdlet.ShouldProcess($Service.Name, 'Start')) { return }
  $Service.Process = $null
  $Service.Since = Get-Date
  $start = @{ FilePath = $Service.File; ArgumentList = $Service.Arguments; WorkingDirectory = $Service.Folder; WindowStyle = 'Hidden'; PassThru = $true
    RedirectStandardOutput = "$log\$($Service.Name).out.log"; RedirectStandardError = "$log\$($Service.Name).err.log"; ErrorAction = 'Stop' }
  try {
    $Service.Process = Start-Process @start
    $null = $Service.Process.Handle   # Windows PowerShell 5 only keeps the exit code when the handle was opened right away
    Write-JarvisLog ('services: {0} started, PID {1}' -f $Service.Name, $Service.Process.Id)
  } catch {
    $Service.LastError = $_.Exception.Message
    Write-JarvisLog ('services: {0} could not be started: {1}' -f $Service.Name, $_.Exception.Message)
  }
}

function Get-LastErrorLine([string]$Path) {
  # the last telling line of an error log ('' when there is none); Python's traceback lines are skipped
  $lines = Get-Content $Path -Tail 40 -ErrorAction SilentlyContinue | Where-Object { $_ -match '\w' -and $_ -notmatch '^\s+(File|\^|~)' }
  return "$($lines | Select-Object -Last 1)"
}

function Test-HelperStopped([pscustomobject]$Service) { return (-not $Service.Process -or $Service.Process.HasExited) }
function Add-HelperFailure([pscustomobject]$Service) {
  # Notes that a helper stopped: LastError, and Fails. One that stops within a minute three times in a row keeps failing (GaveUp) and is not started again.
  if (((Get-Date) - $Service.Since).TotalSeconds -lt 60) { $Service.Fails++ } else { $Service.Fails = 0 }
  $exit = 'not started'
  if ($Service.Process) {   # else LastError already says why it could not be started
    $exit = "exit $($Service.Process.ExitCode)"
    $Service.LastError = Get-LastErrorLine "$log\$($Service.Name).err.log"
  }
  $Service.GaveUp = ($Service.Fails -ge 3)
  $next = if ($Service.GaveUp) { 'keeps stopping, not started again' } else { 'stopped, restarting' }
  Write-JarvisLog "services: $($Service.Name) $next ($exit). Last error: $($Service.LastError)"
}

Stop-JarvisHelper
if (-not $WhatIfPreference) { foreach ($use in @(Get-PortUse $JarvisHelperPorts)) { Write-JarvisLog "services: port $use is used by a program that is not part of Jarvis" } }
foreach ($s in $services) { Start-JarvisHelper $s }
if ($WhatIfPreference) { exit 0 }
Write-Host (Get-StatusHeader)
try {
  while ($true) {
    Start-Sleep 5
    foreach ($s in $services) {
      if ($s.GaveUp -or -not (Test-HelperStopped $s)) { continue }
      Add-HelperFailure $s
      if (-not $s.GaveUp) { Start-JarvisHelper $s }
      $statusNext = Get-Date   # the list shows it at once
    }
    if ((Get-Date) -ge $statusNext) {
      $statusNext = (Get-Date).AddSeconds(10)
      try { Show-JarvisStatus -Status (Get-JarvisStatus (Get-JarvisProbe -Repo $Repo -Service $services)) -Screen $screen } catch { Write-JarvisLog "status list failed: $($_.Exception.Message)" }
    }
  }
} finally {
  Stop-JarvisHelper
  Write-Host "All stopped."
}
