# Unit tests for tools\jarvis-models.ps1. LM Studio itself is never called: a function stands in for lms.exe.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-models.ps1')

Describe 'Select-NewestCudaEngine' {
  $n = 'llama.cpp-win-x86_64-nvidia-cuda{0}-avx2'
  $e = @(
    [pscustomobject]@{ Name = ($n -f '13'); Version = '2.9.0'; MinDriver = 13000 }
    [pscustomobject]@{ Name = ($n -f '13'); Version = '2.87.0'; MinDriver = 13000 }
    [pscustomobject]@{ Name = ($n -f '12'); Version = '2.87.1'; MinDriver = 12040 }
    [pscustomobject]@{ Name = ($n -f ''); Version = '2.87.1'; MinDriver = 0 }
  )
  It 'picks the newest CUDA generation, then the newest version' { Select-NewestCudaEngine $e 13050 | Should Be (($n -f '13') + '@2.87.0') }
  It 'takes a later CUDA generation by itself' { Select-NewestCudaEngine ($e + [pscustomobject]@{ Name = ($n -f '14'); Version = '3.0.0'; MinDriver = 14000 }) 14000 | Should Be (($n -f '14') + '@3.0.0') }
  It 'skips engines the driver is too old for' { Select-NewestCudaEngine $e 12080 | Should Be (($n -f '12') + '@2.87.1') }
  It 'picks nothing without an NVIDIA card or engines' {
    Select-NewestCudaEngine $e 0 | Should BeNullOrEmpty
    Select-NewestCudaEngine @() 13050 | Should BeNullOrEmpty
  }
}

Describe 'Get-ModelDownloadState and Test-ModelDownloadActive' {
  function Write-StateFile([string]$Text) { [System.IO.File]::WriteAllText($JarvisDownloadStateFile, $Text) }
  It 'no file: nothing, not active' { Get-ModelDownloadState | Should BeNullOrEmpty; Test-ModelDownloadActive | Should Be $false }
  It 'a file without fields: nothing' { Write-StateFile 'downloading'; Get-ModelDownloadState | Should BeNullOrEmpty }
  It 'a running download is active' {
    Write-StateFile "downloading|12%|$PID|a/b"
    $s = Get-ModelDownloadState
    $s.State | Should Be 'downloading'; $s.Text | Should Be '12%'; $s.Alive | Should Be $true; $s.Target | Should Be 'a/b'
    Test-ModelDownloadActive | Should Be $true
  }
  It 'reads back what the download wrote, also a text with the signs of the format in it' {
    Write-ModelDownloadState -State 'failed' -Text "a|b`r`nc" -Target 'x/y'
    $s = Get-ModelDownloadState
    "$($s.State);$($s.Text);$($s.Target);$($s.Alive)" | Should Be 'failed;a b  c;x/y;True'
  }
  It 'the file of an ended process is not active' { Write-StateFile 'downloading|12%|2147483646|a/b'; Test-ModelDownloadActive | Should Be $false }
  It 'a failed or finished download is not active' { foreach ($st in 'failed', 'done') { Write-StateFile "$st|x|$PID|a/b"; Test-ModelDownloadActive | Should Be $false } }
}

Describe 'model download helpers' {
  It 'reads the last percentage of a line' {
    Get-ProgressPercent '10% ... 42.5 %' | Should Be '42.5'
    Get-ProgressPercent 'done' | Should Be ''
  }
  It 'prefers the 4-bit file and skips picture parts and split folders' {
    $files = @(@{ rfilename = 'mmproj-Q4_K_M.gguf'; size = 1 }, @{ rfilename = 'a/m-Q4_K_M.gguf'; size = 2 }, @{ rfilename = 'm-Q8_0.gguf'; size = 9 }, @{ rfilename = 'm-Q4_K_M.gguf'; size = 5 } | ForEach-Object { [pscustomobject]$_ })
    (Select-GgufFile $files).rfilename | Should Be 'm-Q4_K_M.gguf'
  }
  It 'skips names that are not safe in a path or a command line' {
    foreach ($name in '..\x.gguf', 'a b.gguf', 'a"b.gguf', 'x.gguf.exe') { Select-GgufFile @([pscustomobject]@{ rfilename = $name; size = 1 }) | Should BeNullOrEmpty }
  }
  It 'takes the smallest file when no known type is there, nothing when there is none' {
    (Select-GgufFile @([pscustomobject]@{ rfilename = 'x2.gguf'; size = 8 }, [pscustomobject]@{ rfilename = 'x1.gguf'; size = 3 })).rfilename | Should Be 'x1.gguf'
    Select-GgufFile @([pscustomobject]@{ rfilename = 'readme.md'; size = 8 }) | Should BeNullOrEmpty
  }
  It 'finds the ONE new model as a plain key' {
    Mock Get-DownloadedModel { [pscustomobject]@{ modelKey = 'old' }; [pscustomobject]@{ modelKey = 'new' } }
    $key = Get-NewModelKey -Lms 'lms' -Before 'old'
    ($key -is [string]) | Should Be $true
    $key | Should Be 'new'
    Get-NewModelKey -Lms 'lms' -Before 'old', 'new' | Should BeNullOrEmpty
    Get-NewModelKey -Lms 'lms' -Before 'old', 'new' -Known 'new' | Should Be 'new'
  }
}

Describe 'Install-OnlineModel' {
  $steps = New-Object System.Collections.Generic.List[string]
  $onStep = { param($State, $Text) $steps.Add("${State}: $Text") }
  Mock Invoke-LmsGet { 1 }
  Mock Start-Sleep { }
  Mock Get-DownloadedModel { if ($script:onDisk) { [pscustomobject]@{ modelKey = 'new' } } }
  Mock Save-HuggingFaceModel { $script:onDisk = $true; $true }
  It 'takes the file from Hugging Face when LM Studio refuses, and returns the key after the test' {
    $script:onDisk = $false
    Mock Test-ModelToolCall { $true }
    Install-OnlineModel -Lms 'lms' -RepoId 'a/b' -OnStep $onStep | Should Be 'new'
    ($steps -join ',') | Should Be 'downloading: starting,testing: testing new for tool calls'
  }
  It 'finds a model of this repository that was there before, without a second download' {
    Mock Get-DownloadedModel { [pscustomobject]@{ modelKey = 'other'; path = 'a/bb/x.gguf' }; [pscustomobject]@{ modelKey = 'b-key'; path = 'A/b/m.gguf' } }
    Mock Save-HuggingFaceModel { throw 'downloaded again' }
    Mock Test-ModelToolCall { $true }
    Install-OnlineModel -Lms 'lms' -RepoId 'a/b' -OnStep $onStep | Should Be 'b-key'
  }
}

Describe 'Install-OnlineModel with a model that cannot call tools' {
  Mock Invoke-LmsGet { 0 }
  Mock Get-DownloadedModel { if ($script:onDisk) { [pscustomobject]@{ modelKey = 'new' } }; $script:onDisk = $true }
  It 'returns nothing' {
    $script:onDisk = $false
    Mock Test-ModelToolCall { $false }
    Install-OnlineModel -Lms 'lms' -RepoId 'a/b' -OnStep { } | Should BeNullOrEmpty
  }
}

Describe 'Install functions when the model list cannot be read' {
  Mock Start-Sleep { }
  Mock Invoke-LmsGet { $script:downloads++; 0 }
  Mock Test-ModelToolCall { $true }
  function Get-DownloadedModel { $script:asked++; if ($script:asked -le $script:failures) { throw 'lms ls failed' }; foreach ($key in $script:keys) { [pscustomobject]@{ modelKey = $key } } }
  function Initialize-Test([int]$Failures) { $script:failures = $Failures; $script:asked = 0; $script:downloads = 0; $script:keys = 'old', 'qwen3.5-2b' }
  $tier = $JarvisModelTiers[0]
  It 'asks once more, because LM Studio may still be waking up' {
    Initialize-Test -Failures 1
    Install-TierModel -Lms 'lms' -Tier $tier -OnStep { } | Should Be 'qwen3.5-2b'
    $script:downloads | Should Be 1
  }
  It 'downloads nothing and does not take an older model for the new one' {
    Initialize-Test -Failures 2
    Install-TierModel -Lms 'lms' -Tier $tier -OnStep { } | Should BeNullOrEmpty
    Initialize-Test -Failures 2
    Install-OnlineModel -Lms 'lms' -RepoId 'a/b' -OnStep { } | Should BeNullOrEmpty
    $script:downloads | Should Be 0
  }
}

Describe 'Import-LanguageModel' {
  function Find-NvidiaSmi { 'nvidia-smi.exe' }
  function Invoke-TestTool { $script:calls += ($args -join ' ') }
  [System.IO.File]::WriteAllText((Join-Path $JarvisConfigDir 'hud-model-settings.json'), '{"a/one":{"context":16384}}')
  It 'uses the context size saved in the HUD, the default for other models, and the given one first' {
    $script:calls = @()
    Import-LanguageModel -Lms 'Invoke-TestTool' -Model 'a/one'
    Import-LanguageModel -Lms 'Invoke-TestTool' -Model 'a/two'
    Import-LanguageModel -Lms 'Invoke-TestTool' -Model 'a/one' -Context 4096 -UnloadOthers
    $script:calls -join ',' | Should Be 'load a/one -c 16384 -y,load a/two -c 8192 -y,unload --all,load a/one -c 4096 -y'
  }
}

Describe 'Use-NewestCudaEngine' {
  # a small copy of LM Studio's folders: CUDA 12 is selected, CUDA 13 is installed too
  $folder = Join-Path $env:USERPROFILE '.lmstudio'
  $name = 'llama.cpp-win-x86_64-nvidia-cuda{0}-avx2'
  foreach ($engine in @(@{ Name = ($name -f 12); Version = '2.9.0'; Driver = 12040 }, @{ Name = ($name -f 13); Version = '2.8.0'; Driver = 13000 })) {
    $dir = Join-Path $folder "extensions\backends\$($engine.Name)-$($engine.Version)"
    New-Item -ItemType Directory -Force $dir | Out-Null
    @{ name = $engine.Name; version = $engine.Version; gpu = @{ minimum_driver_version = $engine.Driver } } | ConvertTo-Json | Set-Content (Join-Path $dir 'backend-manifest.json')
  }
  New-Item -ItemType Directory -Force (Join-Path $folder '.internal') | Out-Null
  @{ formatDefaults = @{ gguf = ($name -f 12) }; versions = @{ ($name -f 12) = '2.9.0' } } | ConvertTo-Json | Set-Content (Join-Path $folder '.internal\backend-preferences-v2.json')
  $old = ($name -f 12) + '@2.9.0'
  $new = ($name -f 13) + '@2.8.0'
  function Get-CudaDriverVersion { return $script:driver }
  function Invoke-TestTool { $script:calls += ($args -join ' '); $global:LASTEXITCODE = 0; if ($args[1] -eq 'survey') { $script:survey } }
  function Invoke-Test([int]$Driver, [string]$Survey) {
    $script:driver = $Driver; $script:survey = $Survey; $script:calls = @()
    return (Use-NewestCudaEngine 'Invoke-TestTool')
  }
  It 'selects the newest engine and says that it changed' {
    Invoke-Test -Driver 13050 -Survey 'NVIDIA RTX (CUDA)' | Should Be $true
    $script:calls -join ',' | Should Be "runtime select $new,runtime survey"
  }
  It 'goes back to the engine from before when the new one does not see the graphics card' {
    Invoke-Test -Driver 13050 -Survey 'CPU only' | Should Be $false
    $script:calls -join ',' | Should Be "runtime select $new,runtime survey,runtime select $old"
  }
  It 'changes nothing when the best engine is selected already or there is no NVIDIA card' {
    foreach ($driver in 12080, 0) { Invoke-Test -Driver $driver | Should Be $false; $script:calls.Count | Should Be 0 }
  }
}

Describe 'Enable-ArmLmStudioEngine' {
  New-Item -ItemType Directory -Force (Join-Path $env:USERPROFILE '.lmstudio\extensions\backends\llama.cpp-win-arm64-2.54.0'), (Join-Path $env:USERPROFILE '.lmstudio\.internal') | Out-Null
  $file = Join-Path $env:USERPROFILE '.lmstudio\.internal\backend-preferences-v2.json'
  $other = '{"formatDefaults":{"gguf":"x86","mlx":"m"},"versions":{"x86":"1.0"}}'
  Mock Start-Sleep { }
  Mock Get-Process { $script:closed++ }   # only asked for LM Studio, to end it
  Mock Test-ModelDownloadActive { $script:downloading }
  It 'leaves LM Studio alone during a model download' {
    [System.IO.File]::WriteAllText($file, $other)
    $script:closed = 0; $script:downloading = $true
    Enable-ArmLmStudioEngine
    $script:closed | Should Be 0
    [System.IO.File]::ReadAllText($file) | Should Be $other
  }
  It 'selects the ARM engine, keeps the other settings, and has nothing to do the next time' {
    $script:closed = 0; $script:downloading = $false
    foreach ($run in 1, 2) { Enable-ArmLmStudioEngine }
    $script:closed | Should Be 1
    $saved = Get-Content $file -Raw | ConvertFrom-Json
    "$($saved.formatDefaults.gguf) $($saved.versions.'llama.cpp-win-arm64') $($saved.formatDefaults.mlx)" | Should Be 'llama.cpp-win-arm64 2.54.0 m'
  }
}

Restore-UserProfile
