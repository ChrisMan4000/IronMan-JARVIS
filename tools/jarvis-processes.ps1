# Finds the running programs that belong to Jarvis, so stop-jarvis.ps1 and services.ps1 end those and nothing else.
# Dot-source it; it loads jarvis-common.ps1 itself and only defines a constant and functions.
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')

# The programs Jarvis parts run in. An editor that has services.ps1 open is not one of them. Windows Terminal is missing on purpose:
# its process can also hold windows of other programs, so stop-jarvis.ps1 closes the Jarvis window by itself.
$script:JarvisHostPattern = '^(powershell|pwsh|python[\w.]*|uvw?|jarvis|node|cmd)(\.exe)?$'

function Test-FolderInText {
  [OutputType([bool])]
  param([string]$Text, [string[]]$Folder)
  # True when a path inside one of the folders is part of the text (a command line or a program path).
  $plain = $Text.Replace('/', '\')
  foreach ($f in $Folder) {
    if ($f -and $plain.IndexOf($f.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
}

function Test-JarvisProcess {
  [OutputType([bool])]
  param([object]$Process, [hashtable]$ById, [string[]]$Folder)
  # True when the process runs from a Jarvis folder. The python.exe of a uv environment only starts the real Python, whose own path and command line
  # do not name the folder, so the programs that started the process count too.
  if (Test-FolderInText "$($Process.CommandLine) $($Process.ExecutablePath)" $Folder) { return $true }
  $child = $Process
  for ($level = 0; $level -lt 4; $level++) {
    $parent = $ById[[int]$child.ParentProcessId]
    if (-not $parent -or $parent.CreationDate -gt $child.CreationDate) { return $false }   # Windows gives the number of an ended parent to a new process
    if (Test-FolderInText $parent.ExecutablePath $Folder) { return $true }
    $child = $parent
  }
  return $false
}

function Select-JarvisProcess {
  [OutputType([int])]
  param([object[]]$Process, [string[]]$Folder, [string]$Pattern, [int[]]$PortOwner = @())
  # The ids of the processes to end: they run from one of the Jarvis folders AND either run a script of the pattern or own a Jarvis port.
  # Process: Win32_Process objects (ProcessId, ParentProcessId, Name, CommandLine, ExecutablePath, CreationDate).
  $byId = @{}
  foreach ($p in $Process) { $byId[[int]$p.ProcessId] = $p }
  foreach ($p in $Process) {
    $runsScript = ($p.Name -match $JarvisHostPattern) -and ($p.CommandLine -match $Pattern)
    if (-not $runsScript -and $PortOwner -notcontains [int]$p.ProcessId) { continue }
    if (Test-JarvisProcess -Process $p -ById $byId -Folder $Folder) { [int]$p.ProcessId }
  }
}

function Get-JarvisFolder {
  [OutputType([string])]
  param([object[]]$Process, [string]$Root)
  # The given project folder plus every other copy of Jarvis that is running (a second copy uses the same ports).
  $folders = @($Root)
  foreach ($p in $Process) {
    foreach ($path in [regex]::Matches("$($p.CommandLine)", '[A-Za-z]:\\[^"<>|*?]+')) {
      foreach ($part in [regex]::Matches($path.Value, '\\(?:tools|frontend|\.venv)\\')) {
        $candidate = $path.Value.Substring(0, $part.Index)
        if ($folders -notcontains $candidate -and (Test-JarvisProjectFolder $candidate)) { $folders += $candidate }
      }
    }
  }
  return $folders
}

function Get-JarvisProcessId {
  [OutputType([int])]
  param([string]$Root, [string]$Pattern, [int[]]$Port = @())
  # Reads the running processes and returns the ids of those to end (see Select-JarvisProcess), never this script itself.
  $running = @(Get-CimInstance Win32_Process)
  $owner = @()
  if ($Port.Count) { $owner = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.OwningProcess }) }
  $ids = Select-JarvisProcess -Process $running -Folder (Get-JarvisFolder $running $Root) -Pattern $Pattern -PortOwner $owner
  return ($ids | Where-Object { $_ -ne $PID } | Sort-Object -Unique)
}

function Get-PortUse {
  [OutputType([string])]
  param([int[]]$Port)
  # Who still listens on these ports, as "5173 (node)".
  $seen = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Sort-Object LocalPort -Unique
  foreach ($c in $seen) { '{0} ({1})' -f $c.LocalPort, (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName }
}
