# Unit tests for stopping and removing Jarvis: which programs, windows and folders are ended or deleted, and which stay.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-processes.ps1')
. (Join-Path $project 'tools\jarvis-window.ps1')
. (Join-Path $project 'tools\jarvis-models.ps1')

Describe 'Select-JarvisProcess' {
  $folder = 'C:\Apps\IronMan-JARVIS'
  # number, parent, program, command line, program path, age in minutes
  $running = @(
    @(1, 0, 'powershell.exe', "powershell -File `"$folder\tools\services.ps1`"", 'C:\Windows\powershell.exe', 10),
    @(2, 0, 'python.exe', 'python tools\hwstats.py', "$folder\.venv\Scripts\python.exe", 20),
    @(3, 2, 'python.exe', '"C:\uv\python.exe" tools\hwstats.py', 'C:\uv\python.exe', 10),
    @(4, 0, 'node.exe', "node `"$folder/frontend/node_modules/vite/bin/vite.js`"", 'C:\nodejs\node.exe', 10),
    @(5, 0, 'python.exe', 'python gateway.py', 'C:\Work\other\python.exe', 10),
    @(6, 0, 'Code.exe', "Code.exe `"$folder\tools\services.ps1`"", 'C:\Code\Code.exe', 10),
    @(7, 0, 'node.exe', 'node C:\Work\shop\server.js', 'C:\nodejs\node.exe', 10),
    @(8, 2, 'python.exe', 'python gateway.py', 'C:\Work\other\python.exe', 30),
    @(9, 0, 'python.exe', "python `"${folder}2\tools\hwstats.py`"", 'C:\uv\python.exe', 10)
  ) | ForEach-Object { [pscustomobject]@{ ProcessId = $_[0]; ParentProcessId = $_[1]; Name = $_[2]; CommandLine = $_[3]; ExecutablePath = $_[4]; CreationDate = (Get-Date '2026-01-01').AddMinutes(-$_[5]) } }
  function Get-Pick([string]$Pattern, [int[]]$Owner = @()) { (@(Select-JarvisProcess -Process $running -Folder $folder -Pattern $Pattern -PortOwner $Owner) -join ',') }
  It 'finds the supervisor but not an editor with the same file open' { Get-Pick 'services\.ps1' | Should Be '1' }
  It 'finds a helper and the real Python its environment started, not a folder that only starts the same way' { Get-Pick 'hwstats\.py' | Should Be '2,3' }
  It 'leaves a program of the same name in another folder alone' { Get-Pick 'gateway\.py' | Should Be '' }
  It 'takes a port owner only when it runs from the Jarvis folder' { Get-Pick 'nothing' @(4, 7) | Should Be '4' }
  It 'does not trust a parent that is younger than its child (a reused process number)' { Get-Pick 'nothing' @(8) | Should Be '' }
}

Describe 'Get-JarvisFolder' {
  It 'finds another running copy of Jarvis and ignores other projects' {
    function Test-JarvisProjectFolder([string]$Path) { return ($Path -eq 'D:\tools\My Jarvis') }   # stands in for the look at the disk
    $running = @('powershell -File "D:\tools\My Jarvis\tools\services.ps1"', 'node C:\Work\shop\frontend\x.js', $null | ForEach-Object { [pscustomobject]@{ CommandLine = $_ } })
    (@(Get-JarvisFolder $running 'C:\Apps\IronMan-JARVIS') -join '|') | Should Be 'C:\Apps\IronMan-JARVIS|D:\tools\My Jarvis'
  }
}

Describe 'stop-jarvis.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\stop-jarvis.ps1' 'Test-LmStudioStop')))
  It 'leaves LM Studio alone with an AI provider and for the uninstallers' {
    [System.IO.File]::WriteAllText($JarvisEngineFile, 'lmstudio')
    Test-LmStudioStop | Should Be $true
    Test-LmStudioStop -Keep | Should Be $false
    [System.IO.File]::WriteAllText($JarvisEngineFile, 'cloud')
    Test-LmStudioStop | Should Be $false
    Remove-Item $JarvisEngineFile
  }
  It 'leaves LM Studio open while it downloads a model, and stops it when the download has ended' {
    Write-ModelDownloadState -State 'downloading' -Text '12%' -Target 'a/b'
    Test-LmStudioStop | Should Be $false
    Write-ModelDownloadState -State 'done' -Text 'x' -Target 'a/b'
    Test-LmStudioStop | Should Be $true
    Remove-Item $JarvisDownloadStateFile
  }
}

Describe 'Close-JarvisWindow' {
  # window 10 belongs to a Windows Terminal with one window, 20 and 21 share one, 30 is a console
  function Get-WindowProcessId([IntPtr]$Window) { return @{ 10 = 1; 20 = 2; 21 = 2; 30 = 3 }[[int]$Window] }
  Mock Get-Process { param($Id) [pscustomobject]@{ ProcessName = @{ 1 = 'WindowsTerminal'; 2 = 'WindowsTerminal'; 3 = 'powershell' }[[int]@($Id)[0]] } }
  function Send-CloseMessage([IntPtr]$Window) { $script:closed += "window $Window" }
  function taskkill { $script:closed += "process $($args[1])" }
  function Get-Closed([int[]]$Window) {
    $script:closed = @()
    Close-JarvisWindow -Window ([IntPtr[]]$Window) -TerminalWindow ([IntPtr[]](10, 20, 21))
    return ($script:closed -join ',')
  }
  It 'ends a Windows Terminal that only holds the Jarvis window, once' { Get-Closed 10, 10 | Should Be 'process 1' }
  It 'only closes the window when the same Windows Terminal has another one' { Get-Closed 20 | Should Be 'window 20' }
  It 'only closes the window of another program' { Get-Closed 30 | Should Be 'window 30' }
  It 'does nothing without a Jarvis window' { Get-Closed @() | Should Be '' }
}

Describe 'remove-windows-parts.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\remove-windows-parts.ps1' 'Uninstall-FanFolder')))
  Mock Start-Sleep { }
  $folder = Join-Path $env:USERPROFILE 'fan'
  New-Item -ItemType Directory -Force (Join-Path $folder 'sub') | Out-Null
  It 'keeps a copy without our marker file' {
    Uninstall-FanFolder $folder | Should Be $true
    Test-Path (Join-Path $folder 'sub') | Should Be $true
  }
  It 'deletes the copy with the marker, and has nothing to do afterwards' {
    Set-Content (Join-Path $folder $JarvisFanMarker) 'x'
    foreach ($run in 1, 2) { Uninstall-FanFolder $folder | Should Be $true; Test-Path $folder | Should Be $false }
  }
}

Describe 'uninstall-jarvis.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'uninstall-jarvis.ps1' 'Uninstall-UserFolder')))
  $folder = Join-Path $env:USERPROFILE 'settings'
  New-Item -ItemType Directory -Force (Join-Path $folder 'logs') | Out-Null
  It 'deletes the folder with everything in it' {
    $script:complete = $true
    Uninstall-UserFolder -Path $folder -Label 'settings'
    Test-Path $folder | Should Be $false
    $script:complete | Should Be $true
  }
}

Describe 'removing a folder with a file in use' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\remove-windows-parts.ps1' 'Uninstall-FanFolder')))
  . ([scriptblock]::Create((Get-FunctionText 'uninstall-jarvis.ps1' 'Uninstall-UserFolder')))
  $folder = Join-Path $env:USERPROFILE 'in-use'
  New-Item -ItemType Directory -Force $folder | Out-Null
  Set-Content (Join-Path $folder $JarvisFanMarker) 'x'
  Mock Start-Sleep { }
  Mock Remove-Item { }
  It 'is reported as not complete' {
    Uninstall-FanFolder $folder | Should Be $false
    $script:complete = $true
    Uninstall-UserFolder -Path $folder -Label 'settings'
    $script:complete | Should Be $false
  }
}

Restore-UserProfile
