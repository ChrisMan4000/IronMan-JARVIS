# Unit tests for tools\jarvis-common.ps1.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-common.ps1')

Describe 'Get-RecommendedModelTier' {
  It 'picks the small model without NVIDIA memory' { (Get-RecommendedModelTier 0).Tier | Should Be 1 }
  It 'keeps the small model below 10 GB' { (Get-RecommendedModelTier 9).Tier | Should Be 1 }
  It 'picks the medium model from 10 GB' { (Get-RecommendedModelTier 10).Tier | Should Be 2 }
  It 'keeps the medium model below 22 GB' { (Get-RecommendedModelTier 21).Tier | Should Be 2 }
  It 'picks the large model from 22 GB' { (Get-RecommendedModelTier 22).Tier | Should Be 3 }
  It 'has three tiers with valid model ids, growing in size' {
    $JarvisModelTiers.Count | Should Be 3
    foreach ($t in $JarvisModelTiers) { (Test-ModelId $t.Id) | Should Be $true; (Test-ModelId $t.Key) | Should Be $true }
    ($JarvisModelTiers[0].Gb -lt $JarvisModelTiers[1].Gb -and $JarvisModelTiers[1].Gb -lt $JarvisModelTiers[2].Gb) | Should Be $true
  }
}

Describe 'Test-ModelId' {
  It 'accepts LM Studio keys and Hugging Face ids' {
    (Test-ModelId 'google/gemma-4-26b-a4b-qat') | Should Be $true
    (Test-ModelId 'lmstudio-community/Qwen3.5-2B-GGUF') | Should Be $true
    (Test-ModelId 'qwen3.5-2b@q4_k_m') | Should Be $true
  }
  It 'refuses anything that could break a command line' {
    (Test-ModelId 'a b') | Should Be $false
    (Test-ModelId 'x;calc') | Should Be $false
    (Test-ModelId "x'y") | Should Be $false
    (Test-ModelId '') | Should Be $false
  }
}

Describe 'ConvertFrom-LmsList' {
  $json = '[{"type":"llm","modelKey":"a/b","sizeBytes":1073741824},{"type":"embedding","modelKey":"nomic-embed","sizeBytes":1},{"type":"llm"}]'
  It 'returns only language models by default (and skips entries without a key)' {
    $m = @(ConvertFrom-LmsList $json)
    $m.Count | Should Be 1
    $m[0].modelKey | Should Be 'a/b'
  }
  It 'returns the embedding models when asked for them' { @(ConvertFrom-LmsList $json 'embedding' | ForEach-Object { $_.modelKey }) -join ',' | Should Be 'nomic-embed' }
  It 'returns nothing for empty output' { @(ConvertFrom-LmsList '').Count | Should Be 0 }
}

Describe 'Test-RepoId' {
  It 'accepts owner/name only' {
    Test-RepoId 'lmstudio-community/Qwen3.5-2B-GGUF' | Should Be $true
    foreach ($id in '', 'name', 'a/b/c', 'a/b c', 'a/b"') { Test-RepoId $id | Should Be $false }
  }
}

Describe 'Get-HomeNetworkAddress' {
  It 'returns one address when the adapter has several' {
    function Get-NetIPConfiguration {
      [pscustomobject]@{ IPv4DefaultGateway = $null; NetAdapter = @{ Status = 'Up' }; IPv4Address = @([pscustomobject]@{ IPAddress = '10.9.9.9' }) }
      [pscustomobject]@{ IPv4DefaultGateway = 'x'; NetAdapter = @{ Status = 'Up' }; IPv4Address = @([pscustomobject]@{ IPAddress = '10.0.0.5' }, [pscustomobject]@{ IPAddress = '10.0.0.6' }) }
    }
    Get-HomeNetworkAddress | Should Be '10.0.0.5'
  }
  It 'returns nothing without a connection' {
    function Get-NetIPConfiguration { }
    Get-HomeNetworkAddress | Should BeNullOrEmpty
  }
}

Describe 'Get-VoiceRecommendation' {
  It 'big NVIDIA card next to the big model: large-v3 on the card and Chatterbox' {
    $r = Get-VoiceRecommendation ([pscustomobject]@{ Vram = 32; Ram = 64; Nvidia = $true; Arm = $false }) 14.6
    $r.Whisper | Should Be 'large-v3'; $r.Device | Should Be 'cuda'; $r.Tts | Should Be 'chatterbox'
  }
  It '12 GB card next to the medium model: small on the card, Kokoro' {
    $r = Get-VoiceRecommendation ([pscustomobject]@{ Vram = 12; Ram = 32; Nvidia = $true; Arm = $false }) 6.7
    $r.Whisper | Should Be 'small'; $r.Device | Should Be 'cuda'; $r.Tts | Should Be 'kokoro'
  }
  It 'no NVIDIA card: processor, int8, Kokoro; base under 16 GB RAM, small above' {
    $r = Get-VoiceRecommendation ([pscustomobject]@{ Vram = 0; Ram = 8; Nvidia = $false; Arm = $false }) -1
    $r.Whisper | Should Be 'base'; $r.Device | Should Be 'cpu'; $r.Compute | Should Be 'int8'; $r.Tts | Should Be 'kokoro'
    (Get-VoiceRecommendation ([pscustomobject]@{ Vram = 0; Ram = 32; Nvidia = $false; Arm = $false }) -1).Whisper | Should Be 'small'
  }
  It 'ARM PC: the light size' { (Get-VoiceRecommendation ([pscustomobject]@{ Vram = 0; Ram = 32; Nvidia = $false; Arm = $true }) -1).Whisper | Should Be 'base' }
  It 'guesses the language model size from the card when it is not given' {
    (Get-VoiceRecommendation ([pscustomobject]@{ Vram = 24; Ram = 64; Nvidia = $true; Arm = $false }) -1).Free | Should Be 7.9
  }
  It 'keeps no memory free for a language model that runs at a provider' {
    $r = Get-VoiceRecommendation ([pscustomobject]@{ Vram = 10; Ram = 32; Nvidia = $true; Arm = $false }) 0
    $r.Free | Should Be 10
    $r.Tts | Should Be 'chatterbox'
    $r.Whisper | Should Be 'large-v3'
  }
  It 'takes the base size when the card is almost full' { (Get-VoiceRecommendation ([pscustomobject]@{ Vram = 10.3; Ram = 32; Nvidia = $true; Arm = $false }) 6.7).Whisper | Should Be 'base' }
  It 'only recommends sizes and voices from the shared lists' {
    $r = Get-VoiceRecommendation ([pscustomobject]@{ Vram = 16; Ram = 32; Nvidia = $true; Arm = $false }) 6.7
    ($JarvisWhisperIds -contains $r.Whisper) | Should Be $true
    ($JarvisVoiceIds -contains $r.Tts) | Should Be $true
  }
}

Describe 'Test-JarvisProjectFolder (guard of the uninstaller)' {
  $dir = Join-Path $env:TEMP ('jarvis-guard-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force (Join-Path $dir 'src\openjarvis') | Out-Null
  It 'refuses a folder without start-jarvis.ps1' { (Test-JarvisProjectFolder $dir) | Should Be $false }
  It 'accepts the project folder' {
    Set-Content (Join-Path $dir 'start-jarvis.ps1') '#'
    (Test-JarvisProjectFolder $dir) | Should Be $true
  }
  It 'refuses short paths, empty paths and the user folder' {
    (Test-JarvisProjectFolder 'C:\') | Should Be $false
    (Test-JarvisProjectFolder '') | Should Be $false
    (Test-JarvisProjectFolder $env:USERPROFILE) | Should Be $false
  }
  Remove-Item $dir -Recurse -Force
}

Describe 'Test-JarvisProjectFolder with Jarvis files everywhere' {
  Mock Test-Path { $true }   # only the place of the folder decides here
  $base = Join-Path $env:TEMP 'guard'
  $saved = $env:windir, $env:ProgramFiles
  $env:windir = Join-Path $base 'win'; $env:ProgramFiles = Join-Path $base 'programs'
  It 'accepts a short path and a folder inside Program Files' {
    Test-JarvisProjectFolder 'C:\Jarvis' | Should Be $true
    Test-JarvisProjectFolder (Join-Path $env:ProgramFiles 'Jarvis') | Should Be $true
  }
  It 'refuses the user folder, Windows, Program Files, folders above them and a drive root' {
    foreach ($f in $env:USERPROFILE, $env:windir, "$($env:ProgramFiles)/", $env:ProgramFiles.ToUpper(), $base, [IO.Path]::GetPathRoot($base)) { Test-JarvisProjectFolder $f | Should Be $false }
  }
  It 'refuses anything that is not a full path' { foreach ($f in '', '.', 'C:', 'C:Jarvis', 'Jarvis') { Test-JarvisProjectFolder $f | Should Be $false } }
  $env:windir, $env:ProgramFiles = $saved
}

Describe 'Test-LiveVoiceReady' {
  $engine = Join-Path $env:USERPROFILE 'voice-engine'
  $packages = Join-Path $engine '.venv\Lib\site-packages'
  $marker = Join-Path $engine ".venv\$JarvisLiveVoiceMarker"
  New-Item -ItemType Directory -Force (Join-Path $engine '.venv\Scripts'), (Join-Path $packages 'torch') | Out-Null
  It 'is false without Python, and with Python alone (an install that stopped early)' {
    Test-LiveVoiceReady $engine | Should Be $false
    Set-Content (Join-Path $engine '.venv\Scripts\python.exe') ''
    Test-LiveVoiceReady $engine | Should Be $false
  }
  It 'accepts a finished install from before the marker by its voice packages' {
    New-Item -ItemType Directory (Join-Path $packages 'qwen_tts') | Out-Null
    Test-LiveVoiceReady $engine | Should Be $false
    New-Item -ItemType Directory (Join-Path $packages 'faster_whisper') | Out-Null
    Test-LiveVoiceReady $engine | Should Be $true
  }
  It 'believes the marker more than the packages' {
    Set-Content $marker 'unfinished'; Test-LiveVoiceReady $engine | Should Be $false
    Set-Content $marker 'complete'; Test-LiveVoiceReady $engine | Should Be $true
  }
}

Describe 'Test-CloudEngine' {
  It 'is true only for the provider engine' {
    Test-CloudEngine | Should Be $false
    [System.IO.File]::WriteAllText($JarvisEngineFile, "lmstudio`r`n"); Test-CloudEngine | Should Be $false
    [System.IO.File]::WriteAllText($JarvisEngineFile, "cloud`r`n"); Test-CloudEngine | Should Be $true
    Remove-Item $JarvisEngineFile
  }
}

Describe 'Write-WizardLine' {
  $f = Join-Path $env:TEMP ('jarvis-status-' + [guid]::NewGuid().ToString('N') + '.txt')
  It 'appends one line per call' {
    Write-WizardLine $f 'STEP 1|a'; Write-WizardLine $f 'DONE|b'
    @(Get-Content $f) -join ',' | Should Be 'STEP 1|a,DONE|b'
  }
  It 'does nothing without a file' { { Write-WizardLine '' 'x' } | Should Not Throw }
  Remove-Item $f -ErrorAction SilentlyContinue
}

Describe 'Test-IPv4Address' {
  It 'accepts an address' { Test-IPv4Address '10.0.0.255' | Should Be $true }
  It 'refuses everything else' { foreach ($a in '', '10.0.0', '10.0.0.256', '10.0.0.1:80', 'host.local') { Test-IPv4Address $a | Should Be $false } }
}

Describe 'Select-LoadedModel' {
  $list = @(
    [pscustomobject]@{ id = 'a'; type = 'llm'; state = 'loaded' }
    [pscustomobject]@{ id = 'b'; type = 'embeddings'; state = 'loaded' }
    [pscustomobject]@{ id = 'c'; type = 'llm'; state = 'not-loaded' }
    [pscustomobject]@{ id = 'd'; type = 'vlm'; state = 'loaded' }
  )
  It 'returns the loaded language models, no embedding model' { (@(Select-LoadedModel $list | ForEach-Object { $_.id }) -join ',') | Should Be 'a,d' }
  It 'returns nothing for an empty list' { @(Select-LoadedModel @()).Count | Should Be 0 }
}

Describe 'Get-HardwareInfo' {
  Mock Get-CimInstance { [pscustomobject]@{ TotalPhysicalMemory = 32GB } }
  function Find-NvidiaSmi { return $script:tool }
  function Show-TestCard { $global:LASTEXITCODE = $script:code; $script:memory }   # stands in for nvidia-smi.exe
  function Get-CardText([string]$Tool, [string[]]$Memory, [int]$Code) {
    $script:tool = $Tool; $script:memory = $Memory; $script:code = $Code
    $hardware = Get-HardwareInfo
    return "$($hardware.Vram) $($hardware.Nvidia) $($hardware.Ram)"
  }
  It 'reads the memory of the first card in GB' { Get-CardText -Tool 'Show-TestCard' -Memory '24564', '8192' | Should Be '24 True 32' }
  It 'counts as a PC without a card when there is none or its driver does not answer' {
    Get-CardText -Tool '' | Should Be '0 False 32'
    Get-CardText -Tool 'Show-TestCard' -Memory 'NVIDIA-SMI has failed' -Code 9 | Should Be '0 False 32'
  }
}

Describe 'Get-DownloadedModel' {
  function Invoke-TestTool { $global:LASTEXITCODE = $script:code; $script:list }   # stands in for lms.exe
  It 'returns the models lms lists' {
    $script:code = 0; $script:list = '[{"type":"llm","modelKey":"a/b"},', '{"type":"embedding","modelKey":"e"}]'
    @(Get-DownloadedModel 'Invoke-TestTool' | ForEach-Object { $_.modelKey }) -join ',' | Should Be 'a/b'
    @(Get-DownloadedModelOrNone 'Invoke-TestTool' 'embedding' | ForEach-Object { $_.modelKey }) -join ',' | Should Be 'e'
  }
  It 'does not take a failure for a PC without models; Get-DownloadedModelOrNone only notes it' {
    $script:code = 3; $script:list = ''
    { Get-DownloadedModel 'Invoke-TestTool' } | Should Throw 'code 3'
    @(Get-DownloadedModelOrNone 'Invoke-TestTool').Count | Should Be 0
    Get-Content $JarvisLogFile -Raw | Should Match 'lms ls failed with code 3'
  }
  It 'is empty without lms' { @(Get-DownloadedModel '').Count | Should Be 0 }
}

Describe 'Get-VenvPackageVersion' {
  function Invoke-TestPython { ' 2.8.0+cu128 ' }
  Mock Test-Path { $script:installed }
  It 'returns the version, and nothing without the environment' {
    $script:installed = $true; Get-VenvPackageVersion -Python 'Invoke-TestPython' -Name 'torch' | Should Be '2.8.0+cu128'
    $script:installed = $false; Get-VenvPackageVersion -Python 'Invoke-TestPython' -Name 'torch' | Should Be ''
  }
}

Restore-UserProfile
