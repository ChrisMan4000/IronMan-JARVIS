# Unit tests for tools\services.ps1 (starting and restarting the helpers) and tools\jarvis-status.ps1 (the list in its window).
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-status.ps1')

Describe 'services.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\services.ps1' 'Start-JarvisHelper', 'Test-HelperStopped', 'Add-HelperFailure', 'Get-LastErrorLine', 'Get-HelperService')))
  $log = $JarvisConfigDir
  function Get-Helper { [pscustomobject]@{ Name = 'demo'; File = 'no-such-program-xyz'; Arguments = 'x'; Folder = $env:TEMP; Process = $null; Fails = 0; Since = Get-Date; GaveUp = $false; LastError = '' } }
  It 'notes a program that cannot be started as stopped, with the reason' {
    $h = Get-Helper
    Start-JarvisHelper $h
    Test-HelperStopped $h | Should Be $true
    $h.LastError | Should Not BeNullOrEmpty
  }
  It 'gives up after three quick failures and keeps the reason' {
    $h = Get-Helper; $h.LastError = 'not found'
    Add-HelperFailure $h; Add-HelperFailure $h
    $h.GaveUp | Should Be $false
    Add-HelperFailure $h
    $h.GaveUp | Should Be $true
    $h.LastError | Should Be 'not found'
  }
  It 'starts counting again after a longer run' {
    $h = Get-Helper; $h.Fails = 2; $h.Since = (Get-Date).AddMinutes(-5)
    Add-HelperFailure $h
    $h.Fails | Should Be 0; $h.GaveUp | Should Be $false
  }
  It 'finds the telling line of an error log' {
    $f = Join-Path $log 'demo.err.log'
    Set-Content $f @('Traceback (most recent call last):', '  File "x.py", line 1', 'ValueError: bad', '')
    Get-LastErrorLine $f | Should Be 'ValueError: bad'
    Get-LastErrorLine (Join-Path $log 'none.log') | Should Be ''
  }
  It 'starts only what is set up, the gateway only with its certificate' {
    $folder = Join-Path $env:USERPROFILE 'repo'; $gateway = Join-Path $folder 'gateway'
    New-Item -ItemType Directory -Force $gateway | Out-Null
    function Get-IdText { @(Get-HelperService -Repo $folder -GatewayDir $gateway | ForEach-Object { $_.Id }) -join ',' }
    Get-IdText | Should Be 'helper,hud'
    Set-Content (Join-Path $gateway 'auth.json') '{}'
    Get-IdText | Should Be 'helper,hud'
    foreach ($file in 'cert.pem', 'key.pem') { Set-Content (Join-Path $gateway $file) 'x' }
    Get-IdText | Should Be 'helper,hud,gateway'
  }
}

Describe 'services.ps1 with every part set up' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\services.ps1' 'Get-HelperService')))
  Mock Test-Path { $true }
  Mock Test-LiveVoiceReady { $true }
  It 'keeps the log file names the documentation gives' {
    @(Get-HelperService -Repo 'C:\x' -GatewayDir 'C:\y' | ForEach-Object { $_.Name }) -join ',' | Should Be 'backup,helper-8765,wake-8766,vite-5173,qwen-voice-8767,gateway-8443'
  }
}

Describe 'jarvis-status.ps1' {
  It 'shows a voice engine that failed to start as a problem, not as loading' {
    function Get-ServiceRow { ConvertTo-StatusRow -Name 'Qwen Voice' -Text 'Running' -Good $true }   # stands in for the running program
    function Get-VoiceRow([string]$Status) { @(Get-LiveVoiceRow ([pscustomobject]@{ Live = [pscustomobject]@{ status = $Status }; Hud = $null; LiveConfig = ''; PortMb = @{} })) }
    $row = (Get-VoiceRow 'error: no GPU')[0]
    $row.Text | Should Be 'Not Working: no GPU'
    $row.Good | Should Be $false
    (Get-VoiceRow 'loading')[0].Text | Should Be 'Loading'
  }
  It 'does not show Whisper and the mood reader as loading when their program has stopped' {
    function Get-ServiceRow { ConvertTo-StatusRow -Name 'Qwen Voice' -Text 'STOPPED, keeps failing' -Good $false }
    $rows = @(Get-LiveVoiceRow ([pscustomobject]@{ Live = $null; Hud = [pscustomobject]@{ qm = $true }; LiveConfig = ''; PortMb = @{} }))
    ($rows | ForEach-Object { $_.Good }) -join ',' | Should Be 'False,False,False'
    $rows[1].Text | Should Be 'Not Working (see Qwen Voice)'
  }
  It 'draws every line of the box in the same width' {
    $row = ConvertTo-StatusRow -Name ('n' * 40) -Text ('Running, ' + 't' * 200) -Good $true -Mb 1234
    $box = @(Get-StatusBox -Status ([pscustomobject]@{ Main = @($row); Voice = @($row); Used = 23000; Total = 24000; Other = 500 }) -Width 90 -Time '12:34')
    $box.Count | Should Be 8
    foreach ($line in $box) { ($line -replace "$([char]27)\[[0-9;]*m", '').Length | Should Be 90 }
  }
  It 'finds a helper by its Id and says what is wrong with it' {
    function Get-RowText([hashtable]$Change) {
      $service = @{ Id = 'hud'; Name = 'vite-1'; Process = [pscustomobject]@{ HasExited = $false }; Fails = 0; GaveUp = $false; LastError = '' }
      foreach ($key in $Change.Keys) { $service[$key] = $Change[$key] }
      $row = Get-ServiceRow -Probe ([pscustomobject]@{ Services = @([pscustomobject]$service); PortMb = @{ 5173 = 7 } }) -Id 'hud' -Label 'HUD' -Detail ', here' -Port 5173
      return "$($row.Text)|$($row.Good)|$($row.Mb)"
    }
    Get-RowText @{} | Should Be 'Running, here|True|7'
    Get-RowText @{ Process = $null } | Should Be 'Restarting|False|7'
    Get-RowText @{ GaveUp = $true; LastError = 'bad' } | Should Be 'STOPPED, keeps failing: bad (logs\vite-1.err.log)|False|7'
    Get-RowText @{ Id = 'other' } | Should Be '||'
  }
  It 'lists LM Studio only when the AI runs on this PC' {
    $probe = [pscustomobject]@{ Services = @(); ServerUp = $true; UsesCloud = $false; LmUp = $false; LmModels = @(); LmMb = 0; PortMb = @{}; FanUp = $false; FanInstalled = $false }
    (@(Get-MainRow $probe) | ForEach-Object { $_.Name }) -join ',' | Should Be 'Jarvis Server 8000,LM Studio 1234'
    $probe.UsesCloud = $true
    (@(Get-MainRow $probe) | ForEach-Object { $_.Name }) -join ',' | Should Be 'Jarvis Server 8000'
  }
}

Restore-UserProfile
