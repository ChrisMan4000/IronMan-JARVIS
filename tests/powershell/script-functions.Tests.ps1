# Unit tests for functions inside the scripts themselves. The scripts are never run: only the text of the tested functions is loaded out of them.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-models.ps1')
. (Join-Path $project 'tools\jarvis-settings.ps1')

Describe 'install-jarvis.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'install-jarvis.ps1' 'Get-ProviderKeyVariable', 'Save-EngineChoice', 'Get-DeviceListJson', 'Get-TadoLoginUrl', 'Confirm-PartWanted', 'Invoke-Uv')))
  It 'saves the key of each provider under its own name' {
    Get-ProviderKeyVariable 'anthropic' | Should Be 'ANTHROPIC_API_KEY'
    Get-ProviderKeyVariable 'google' | Should Be 'GEMINI_API_KEY'
    Get-ProviderKeyVariable 'openai' | Should Be 'OPENAI_API_KEY'
    Get-ProviderKeyVariable 'other' | Should Be 'OPENAI_API_KEY'
  }
  It 'keeps config.toml, the engine file and the model file in step when the engine changes back and forth' {
    [System.IO.File]::WriteAllText($JarvisConfigFile, "[engine]`ndefault = `"lmstudio`"`n")
    Save-EngineChoice -Engine 'cloud' -Model 'claude-x'
    [System.IO.File]::ReadAllText($JarvisConfigFile) | Should Match 'default = "cloud"'
    (Get-Content $JarvisEngineFile) | Should Be 'cloud'
    (Get-Content $JarvisModelFile) | Should Be 'claude-x'
    Save-EngineChoice -Engine 'lmstudio'
    [System.IO.File]::ReadAllText($JarvisConfigFile) | Should Match 'default = "lmstudio"'
    (Get-Content $JarvisEngineFile) | Should Be 'lmstudio'
    Test-Path $JarvisModelFile | Should Be $false
  }
  It 'keeps the saved model when the engine stays the same' {
    [System.IO.File]::WriteAllText($JarvisModelFile, 'a/b')
    Save-EngineChoice -Engine 'lmstudio'
    Get-Content $JarvisModelFile | Should Be 'a/b'
  }
  It 'adds a device to the list, replaces one of the same name and always writes a flat list' {
    $json = Get-DeviceListJson -Json '' -Device ([pscustomobject]@{ name = 'Lamp'; address = '1'; does = 'x' })
    $json.Trim().StartsWith('[') | Should Be $true
    $json = Get-DeviceListJson -Json $json -Device ([pscustomobject]@{ name = 'Fan'; address = '2'; does = 'y' })
    $json = Get-DeviceListJson -Json $json -Device ([pscustomobject]@{ name = 'Lamp'; address = '3'; does = 'z' })
    $list = ConvertFrom-Json $json
    (@($list | ForEach-Object { $_.name + $_.address }) -join ',') | Should Be 'Fan2,Lamp3'
  }
  It 'finds the Tado login page, the one with the code first' {
    Get-TadoLoginUrl "see https://my.tado.com/help and https://login.tado.com/device?user_code=AB12." | Should Be 'https://login.tado.com/device?user_code=AB12'
    Get-TadoLoginUrl 'starting' | Should Be ''
  }
  It 'a given -Want switch is a yes without a question; the wizard is never asked' {
    Mock Read-YesNo { throw 'asked' }
    Confirm-PartWanted -Wanted -Question '?' | Should Be $true
    Confirm-PartWanted -Question '?' -NoAsk | Should Be $false
  }
  It 'Invoke-Uv returns only its result, with the exit code and the output in it' {
    function uv { Write-Output 'line one'; Write-Output 'os error 448'; $global:LASTEXITCODE = 2 }
    $r = Invoke-Uv @('sync')
    @($r).Count | Should Be 1
    $r.Code | Should Be 2
    $r.Text | Should Match 'os error 448'
  }
}

Describe 'install-jarvis.ps1: tool list' {
  . ([scriptblock]::Create((Get-FunctionText 'install-jarvis.ps1' 'Save-ToolList')))
  $script:Repo = $project
  $config = Join-Path $JarvisConfigDir 'tools-test.toml'
  function Get-ToolName { @([regex]::Matches([regex]::Match([System.IO.File]::ReadAllText($config), '(?ms)^enabled = \[(.*?)^\]').Groups[1].Value, '(?m)^\s*"(\w+)"') | ForEach-Object { $_.Groups[1].Value }) }
  It 'starts from config.example.toml without the tools of missing devices' {
    Save-ToolList -Path $config -Wanted @() -Unused 'hue', 'tado_heating', 'oxxify_vent'
    (Get-ToolName) -join ',' | Should Be 'web_search,oracle_search,sonos_control'
  }
  It 'puts a tool back that an earlier run removed, once, and keeps what the user added' {
    [System.IO.File]::WriteAllText($config, [System.IO.File]::ReadAllText($config).Replace('"web_search",', "`"web_search`",`n  `"file_read`","))
    foreach ($run in 1, 2) { Save-ToolList -Path $config -Wanted 'hue', 'sonos_control' -Unused 'tado_heating', 'oxxify_vent' }
    (Get-ToolName) -join ',' | Should Be 'hue,web_search,file_read,oracle_search,sonos_control'
  }
}

Describe 'install-jarvis.ps1: uv sync' {
  . ([scriptblock]::Create((Get-FunctionText 'install-jarvis.ps1' 'Get-UvSyncArgument', 'Invoke-UvSync')))
  $script:Repo = Join-Path $env:USERPROFILE 'repo'
  function Get-VenvPackageVersion([string]$Python, [string]$Name) { return $script:packages[$Name] }
  function Invoke-Uv([string[]]$UvArgs) {
    $script:calls += , ($UvArgs -join ' ')
    $answer = $script:answers[[Math]::Min($script:calls.Count, $script:answers.Count) - 1]
    return @{ Code = $answer; Text = $(if ($answer) { $script:message } else { '' }) }
  }
  function Repair-UvPythonLink { $script:repaired++ }
  function Get-WorkingUvPython { return 'C:\uv\python.exe' }
  function uv { $global:LASTEXITCODE = 0 }
  function Invoke-Test([int[]]$Answer, [string]$Message = 'os error 448') {
    $script:calls = @(); $script:answers = $Answer; $script:message = $Message; $script:repaired = 0
    return (Invoke-UvSync)
  }
  $script:packages = @{}
  It 'a first install has nothing to keep' { (Get-UvSyncArgument) -contains '--inexact' | Should Be $false }
  New-Item -ItemType Directory -Force (Join-Path $script:Repo '.venv\Scripts') | Out-Null
  Set-Content (Join-Path $script:Repo '.venv\Scripts\python.exe') ''
  It 'a rerun keeps extra packages and the graphics card build of torch' {
    $script:packages = @{ torch = '2.8.0+cu128'; 'chatterbox-tts' = '0.1.7' }
    $all = (Get-UvSyncArgument) -join ' '
    foreach ($part in '--inexact', '--no-install-package torch ', '--no-install-package torchaudio', '--no-install-package transformers') { $all.Contains($part) | Should Be $true }
  }
  It 'a processor-only torch may be replaced' {
    $script:packages = @{ torch = '2.8.0+cpu' }
    ((Get-UvSyncArgument) -join ' ') | Should Not Match 'no-install-package'
  }
  It 'does not repair anything for another error' {
    Invoke-Test -Answer 2 -Message 'no internet' | Should Be 2
    $script:calls.Count | Should Be 1; $script:repaired | Should Be 0
  }
  It 'repairs the links on error 448 and tries again' {
    Invoke-Test -Answer 2, 0 | Should Be 0
    $script:calls.Count | Should Be 2; $script:repaired | Should Be 1
  }
  It 'then tries the Python that works and a fresh one, and reports the last code' {
    Invoke-Test -Answer 2, 2, 2, 7 | Should Be 7
    $script:calls[2] | Should Match '--python C:\\uv\\python\.exe$'
    $script:calls[3] | Should Match '--python 3\.12$'
  }
}

Describe 'install-jarvis.ps1: provider, download, database, voice' {
  . ([scriptblock]::Create((Get-FunctionText 'install-jarvis.ps1' 'Get-ProviderKeyVariable', 'Save-ProviderKey', 'Invoke-BackgroundDownload', 'Install-LocationDatabase', 'Expand-GzipFile', 'Save-HudVoice', 'Save-OtherDevice', 'Get-DeviceListJson', 'Receive-WizardSecret', 'Get-WebSearchKeyVariable', 'Save-WebSearch', 'Connect-HueBridge')))
  $script:StatusFile = ''
  It 'forgets the address of another provider, else the new key would go there' {
    $script:saved = @{ OPENAI_BASE_URL = 'https://old.example' }
    function Save-UserVariable([string]$Name, [string]$Value) { $script:saved[$Name] = $Value }
    function Clear-UserVariable([string]$Name) { $script:saved.Remove($Name) }
    Save-ProviderKey -Provider 'openai' -Model 'm' -ApiKey 'k1'
    $script:saved.ContainsKey('OPENAI_BASE_URL') | Should Be $false
    $script:saved['OPENAI_API_KEY'] | Should Be 'k1'
    Save-ProviderKey -Provider 'other' -Model 'm' -BaseUrl 'https://new.example' -ApiKey 'k2'
    $script:saved['OPENAI_BASE_URL'] | Should Be 'https://new.example'
  }
  It 'takes a key of the wizard out of the environment' {
    $env:JARVIS_TEST_KEY = 'secret'
    Receive-WizardSecret 'JARVIS_TEST_KEY' | Should Be 'secret'
    Test-Path Env:\JARVIS_TEST_KEY | Should Be $false
    Receive-WizardSecret 'JARVIS_TEST_KEY' | Should BeNullOrEmpty
  }
  It 'saves the web search provider with its key, and nothing for an unknown one' {
    function Save-UserVariable([string]$Name, [string]$Value) { $script:saved += "$Name=$Value" }
    function Get-Saved([string]$Engine, [string]$Key) { $script:saved = @(); Save-WebSearch -Engine $Engine -Key $Key; return ($script:saved -join ',') }
    Get-Saved -Engine 'tavily' -Key 'k' | Should Be 'OPENJARVIS_WEB_SEARCH_ENGINE=tavily,TAVILY_API_KEY=k'
    Get-Saved -Engine 'tavily' | Should Be 'OPENJARVIS_WEB_SEARCH_ENGINE=tavily'
    Get-Saved -Engine 'duckduckgo' -Key 'k' | Should Be 'OPENJARVIS_WEB_SEARCH_ENGINE=duckduckgo'
    foreach ($engine in '', 'bing') { Get-Saved -Engine $engine -Key 'k' | Should Be '' }
  }
  It 'pairs with the Hue bridge: the wizard keeps a saved key, the console asks for the button and for a new key' {
    function Save-UserVariable { }
    Mock Read-Host { $script:asked++ }
    Mock Invoke-RestMethod { , @([pscustomobject]@{ success = [pscustomobject]@{ username = 'new-key' } }) }
    $keyFile = Join-Path $JarvisConfigDir 'hue-key.txt'
    [System.IO.File]::WriteAllText($keyFile, 'old-key')
    $script:asked = 0
    Connect-HueBridge -Ip 'no address' -AskForButton
    Connect-HueBridge -Ip '10.0.0.5'
    Get-Content $keyFile | Should Be 'old-key'
    $script:asked | Should Be 0
    Connect-HueBridge -Ip '10.0.0.5' -AskForButton
    Get-Content $keyFile | Should Be 'new-key'
    $script:asked | Should Be 1
  }
  It 'does not start a second download while one is running' {
    function Show-LmStudioDownload { }
    Mock Invoke-CimMethod { $script:started++; [pscustomobject]@{ ReturnValue = 0 } }
    $script:Repo = $project; $script:started = 0
    $state = "downloading|12%|$PID|a/b"
    [System.IO.File]::WriteAllText($JarvisDownloadStateFile, $state)
    Invoke-BackgroundDownload -Lms 'lms' -Tier 1 | Should Be $false
    $script:started | Should Be 0
    [System.IO.File]::ReadAllText($JarvisDownloadStateFile) | Should Be $state
    [System.IO.File]::WriteAllText($JarvisDownloadStateFile, "failed|x|$PID|a/b")
    Invoke-BackgroundDownload -Lms 'lms' -Tier 1 | Should Be $true
    $script:started | Should Be 1
    Test-Path $JarvisDownloadStateFile | Should Be $false
  }
  It 'keeps no broken location database, so the next run tries again' {
    $script:Repo = Join-Path $env:USERPROFILE 'geo'
    New-Item -ItemType Directory -Force (Join-Path $script:Repo 'tools') | Out-Null
    Mock Invoke-WebRequest { param([string]$OutFile) [System.IO.File]::WriteAllBytes($OutFile, $script:download) }
    $script:download = [byte[]](1..50)
    Install-LocationDatabase
    @(Get-ChildItem (Join-Path $script:Repo 'tools')).Count | Should Be 0
    $packed = New-Object IO.MemoryStream
    $zip = New-Object IO.Compression.GZipStream($packed, [IO.Compression.CompressionMode]::Compress)
    $zip.Write((New-Object byte[] 2000000), 0, 2000000); $zip.Close()
    $script:download = $packed.ToArray()
    Install-LocationDatabase
    (@(Get-ChildItem (Join-Path $script:Repo 'tools')) | ForEach-Object { "$($_.Name) $($_.Length)" }) -join ',' | Should Be 'dbip.mmdb 2000000'
  }
  It 'saves the HUD voice engine in the console too' {
    Save-HudVoice
    (Get-Content $JarvisHudSettingsFile -Raw | ConvertFrom-Json).qv | Should Be $false
  }
  It 'keeps an unreadable device list before it starts a new one' {
    $file = Join-Path $JarvisConfigDir 'other-devices.json'
    [System.IO.File]::WriteAllText($file, '{broken')
    Save-OtherDevice -Name 'Lamp' -Address '1' -Purpose 'x'
    [System.IO.File]::ReadAllText("$file.bad") | Should Be '{broken'
    [System.IO.File]::ReadAllText($file) | Should Match 'Lamp'
  }
}

Describe 'start-jarvis.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'start-jarvis.ps1' 'Get-ModelReload', 'Get-FirstModelId', 'Import-FirstWorkingModel', 'Import-StartModel', 'Resolve-StartModelOrExit', 'Test-SpeechModelMissing')))
  # stand-ins: LM Studio's memory holds one model; $canLoad says which ones load
  function Exit-WithMessage([string]$Text) { throw $Text }
  function Get-LoadedModel { return $script:memory }
  function Get-DownloadedModelOrNone { foreach ($key in 'a/one', 'a/two', 'bad name', 'a/three') { [pscustomobject]@{ modelKey = $key } } }
  function Import-LanguageModel([string]$Lms, [string]$Model, [int]$Context, [switch]$UnloadOthers) {
    if ($UnloadOthers) { $script:memory = $null }
    $script:loads += "$Model $Context"
    if ($script:canLoad -contains $Model) { $script:memory = [pscustomobject]@{ id = $Model; loaded_context_length = $Context } }
  }
  function Initialize-Test([string]$Loaded, [int]$Context, [string[]]$CanLoad) {
    $script:loads = @(); $script:canLoad = $CanLoad; $script:memory = $null
    if ($Loaded) { $script:memory = [pscustomobject]@{ id = $Loaded; loaded_context_length = $Context } }
    Remove-Item $JarvisDownloadStateFile -ErrorAction SilentlyContinue
  }
  [System.IO.File]::WriteAllText($JarvisModelFile, "a/two`r`n")
  [System.IO.File]::WriteAllText((Join-Path $JarvisConfigDir 'hud-model-settings.json'), '{"a/one":{"context":16384}}')
  It 'leaves a loaded model with the saved context alone' {
    Initialize-Test -Loaded 'a/one' -Context 16384
    Import-StartModel -Lms 'lms'
    $script:loads.Count | Should Be 0
    Resolve-StartModelOrExit | Should Be 'a/one'
  }
  It 'loads it again for another saved context, unless -KeepContext was given' {
    Initialize-Test -Loaded 'a/one' -Context 4096 -CanLoad 'a/one'
    Import-StartModel -Lms 'lms' -KeepContext
    $script:loads.Count | Should Be 0
    Import-StartModel -Lms 'lms'
    $script:loads -join ',' | Should Be 'a/one 16384'
  }
  It 'loads it again on a new engine, with -KeepContext in its present size' {
    Initialize-Test -Loaded 'a/one' -Context 4096 -CanLoad 'a/one'
    Import-StartModel -Lms 'lms' -CudaRuntimeChanged -KeepContext
    $script:loads -join ',' | Should Be 'a/one 4096'
  }
  It 'takes another model when the reload fails' {
    Initialize-Test -Loaded 'a/one' -Context 4096 -CanLoad 'a/two'
    Import-StartModel -Lms 'lms'
    $script:loads -join ',' | Should Be 'a/one 16384,a/two 8192'
    Resolve-StartModelOrExit | Should Be 'a/two'
  }
  It 'tries the saved model first, then the others with a usable name' {
    Initialize-Test -CanLoad 'a/three'
    Import-StartModel -Lms 'lms'
    $script:loads -join ',' | Should Be 'a/two 8192,a/one 16384,a/three 8192'
    Resolve-StartModelOrExit | Should Be 'a/three'
  }
  It 'starts with the model that is still downloading, and stops when there is none at all' {
    Initialize-Test
    { Resolve-StartModelOrExit } | Should Throw 'No language model could be loaded'
    [System.IO.File]::WriteAllText($JarvisDownloadStateFile, "downloading|12%|$PID|b/new")
    Resolve-StartModelOrExit | Should Be 'b/new'
    Remove-Item $JarvisDownloadStateFile
  }
  It 'looks for the Whisper size of [speech] only' {
    [System.IO.File]::WriteAllText($JarvisConfigFile, "[speech]`nbackend = `"x`"`n[other]`nmodel = `"y`"`n")
    Test-SpeechModelMissing | Should Be $false
    [System.IO.File]::WriteAllText($JarvisConfigFile, "[speech]`nmodel = `"small`"`n")
    Test-SpeechModelMissing | Should Be $true
    New-Item -ItemType File -Force (Join-Path $JarvisConfigDir 'whisper\small\model.bin') | Out-Null
    Test-SpeechModelMissing | Should Be $false
  }
}

Describe 'voice-setup.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\voice-setup.ps1' 'Install-WorkingWhisper', 'Install-WorkingChatterbox', 'Save-VoiceSetting', 'Write-VoiceFailure', 'Read-WhisperSize', 'Read-VoiceChoice')))
  function Write-VoiceStep { }
  Mock Read-Host { $script:answer }
  function Invoke-ProjectPython([string]$Code, [string[]]$PyArgs, [switch]$Live) {
    $script:tests += ($PyArgs -join ' ')
    if ($script:works -contains $script:tests.Count) { return 'WHISPER_OK CHATTERBOX_OK' }
    return 'error'
  }
  function Get-WhisperText([int[]]$Works, [string]$Size, [string]$Device) {
    $script:tests = @(); $script:works = $Works
    $r = Install-WorkingWhisper -Size $Size -Device $Device -Compute 'float16'
    return "$($r.Size) $($r.Device) $($r.Compute) $($r.Ok)"
  }
  It 'keeps the choice when it works' { Get-WhisperText -Works 1 -Size 'large-v3' -Device 'cuda' | Should Be 'large-v3 cuda float16 True' }
  It 'falls back to the processor with a smaller size' { Get-WhisperText -Works 2 -Size 'large-v3' -Device 'cuda' | Should Be 'small cpu int8 True' }
  It 'tests once more after a fresh download, and says when nothing worked' {
    Get-WhisperText -Works 2 -Size 'base' -Device 'cpu' | Should Be 'base cpu float16 True'
    Get-WhisperText -Works 9 -Size 'base' -Device 'cpu' | Should Be 'base cpu float16 False'
    $script:tests.Count | Should Be 2
  }
  It 'tries Chatterbox Turbo when the bigger model does not load' {
    $script:tests = @(); $script:works = 2
    Install-WorkingChatterbox 'v3' | Should Be 'turbo'
    $script:tests -join ',' | Should Be 'v3,turbo'
    $script:tests = @(); $script:works = @()
    Install-WorkingChatterbox 'turbo' | Should Be ''
    $script:tests.Count | Should Be 1
  }
  It 'takes the recommended entry for Enter and the number that was typed' {
    $script:answer = ''
    Read-WhisperSize 'small' | Should Be 'small'
    Read-VoiceChoice -Recommended 'chatterbox' -Nvidia | Should Be 'chatterbox'
    $script:answer = '1'
    Read-WhisperSize 'small' | Should Be 'tiny'
    $script:answer = '99'
    Read-WhisperSize 'small' | Should Be ''
    Read-VoiceChoice -Recommended 'chatterbox' -Nvidia | Should Be 'kokoro'
  }
  It 'writes the choice into [speech]; without a settings file the setup counts as not complete' {
    $speech = [pscustomobject]@{ Size = 'small'; Device = 'cpu'; Compute = 'int8'; Ok = $true }
    [System.IO.File]::WriteAllText($JarvisConfigFile, "[speech]`ntts_backend = `"chatterbox`"`nvoice_id = `"C:/clip.wav`"`n")
    $script:complete = $true
    Save-VoiceSetting -Speech $speech -Voice 'kokoro' -VoiceId ''
    $toml = [System.IO.File]::ReadAllText($JarvisConfigFile)
    (Get-SpeechValue $toml 'model'), (Get-SpeechValue $toml 'device'), (Get-SpeechValue $toml 'tts_backend'), (Get-SpeechValue $toml 'voice_id') -join ',' | Should Be 'small,cpu,kokoro,am_adam'
    $script:complete | Should Be $true
    Remove-Item $JarvisConfigFile
    Save-VoiceSetting -Speech $speech -Voice 'kokoro' -VoiceId ''
    $script:complete | Should Be $false
  }
}

Describe 'phone-access.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\phone-access.ps1' 'Test-CertificateFit', 'Move-OldCertificate')))
  $later = (Get-Date).AddDays(90)
  It 'accepts a certificate with this address in it' { Test-CertificateFit -Address '10.0.0.5' -Name 'IP Address=10.0.0.5, DNS Name=localhost' -End $later | Should Be $true }
  It 'refuses an address that only starts or ends the same way' {
    foreach ($name in '10.0.0.50', '110.0.0.5', '10.0.0.5.1', '10a0b0c5', '') { Test-CertificateFit -Address '10.0.0.5' -Name $name -End $later | Should Be $false }
  }
  It 'refuses a certificate that ends within a week' { Test-CertificateFit -Address '10.0.0.5' -Name '10.0.0.5' -End (Get-Date).AddDays(6) | Should Be $false }
  It 'puts the old files aside without replacing the ones put aside before' {
    $folder = Join-Path $env:USERPROFILE 'gateway'
    New-Item -ItemType Directory -Force $folder | Out-Null
    foreach ($run in 'one', 'two') {
      foreach ($file in 'cert.pem', 'key.pem') { Set-Content (Join-Path $folder $file) $run }
      Move-OldCertificate $folder
    }
    (@(Get-ChildItem $folder | Sort-Object Name | ForEach-Object { "$($_.Name) $(Get-Content $_.FullName)" }) -join ',') | Should Be 'cert.pem.old1 one,cert.pem.old2 two,key.pem.old1 one,key.pem.old2 two'
  }
}

Describe 'document-search-setup.ps1' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\document-search-setup.ps1' 'Resolve-RagFolder', 'Get-RagSetting')))
  Mock Read-Host { param([string]$Prompt) $script:question = $Prompt; $script:answer }
  It 'offers the saved folder and takes it for Enter' {
    $script:answer = ''
    Resolve-RagFolder -Default 'C:\default' -Question 'Folder' -Saved 'D:\saved' | Should Be 'D:\saved'
    $script:question.Contains('Enter = D:\saved') | Should Be $true
    Resolve-RagFolder -Default 'C:\default' -Question 'Folder' | Should Be 'C:\default'
  }
  It 'takes a folder that was given or typed, also when it is the default' {
    Resolve-RagFolder -Given 'C:\default' -Default 'C:\default' -Question 'Folder' -Saved 'D:\saved' -NoAsk | Should Be 'C:\default'
    $script:answer = 'C:\default'
    Resolve-RagFolder -Default 'C:\default' -Question 'Folder' -Saved 'D:\saved' | Should Be 'C:\default'
  }
  It 'never asks with -NoAsk' {
    Mock Read-Host { throw 'asked' }
    Resolve-RagFolder -Default 'C:\default' -Question 'Folder' -Saved 'D:\saved' -NoAsk | Should Be 'D:\saved'
  }
  It 'keeps unreadable settings as a copy and goes on with the defaults' {
    $file = Join-Path $JarvisConfigDir 'big-rag.json'
    [System.IO.File]::WriteAllText($file, '{broken')
    (Get-RagSetting $file).retrievalLimit | Should Be 5
    [System.IO.File]::ReadAllText("$file.bad") | Should Be '{broken'
  }
}

Describe 'document-search-setup.ps1 on a second run' {
  . ([scriptblock]::Create((Get-FunctionText 'tools\document-search-setup.ps1' 'Get-RagSetting')))
  # Windows PowerShell 5 reads a file without a byte order mark in the old Windows code page; here every PowerShell does
  Mock Get-Content { param($Path) [System.IO.File]::ReadAllText("$Path", [System.Text.Encoding]::GetEncoding(28591)) }
  It 'reads back a folder with an umlaut as it was saved' {
    $folder = "C:\Users\J$([char]0xF6)rg\Documents"
    $file = Join-Path $JarvisConfigDir 'big-rag-umlaut.json'
    [System.IO.File]::WriteAllText($file, (@{ documentsDirectory = $folder } | ConvertTo-Json), $JarvisUtf8)
    (Get-RagSetting $file).documentsDirectory | Should Be $folder
  }
}

Describe 'model-search.ps1' {
  $inv = [Globalization.CultureInfo]::InvariantCulture
  . ([scriptblock]::Create((Get-FunctionText 'tools\model-search.ps1' 'Get-ModelSizeEstimate', 'Get-ModelCandidate', 'Get-ScoredModel', 'Format-BestLine')))
  $new = (Get-Date).ToUniversalTime().AddDays(-2).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', $inv)
  $old = (Get-Date).ToUniversalTime().AddDays(-400).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', $inv)
  $list = @(
    [pscustomobject]@{ id = 'c/Qwen3-8B-GGUF'; createdAt = $old; downloads = 100; likes = 5; tags = @('gguf') }
    [pscustomobject]@{ id = 'c/Qwen3.5-9B-GGUF'; createdAt = $new; downloads = 100; likes = 5; tags = @('gguf') }
    [pscustomobject]@{ id = 'c/Qwen3-70B-GGUF'; createdAt = $new; downloads = 9; likes = 1; tags = @() }
    [pscustomobject]@{ id = 'c/Qwen3-VL-8B-GGUF'; createdAt = $new; downloads = 9; likes = 1; tags = @() }
    [pscustomobject]@{ id = 'c/Unknown-8B-GGUF'; createdAt = $new; downloads = 9; likes = 1; tags = @() }
    [pscustomobject]@{ id = 'c/Qwen3-8B-MLX'; createdAt = $new; downloads = 9; likes = 1; tags = @() }
  )
  It 'estimates the size from the name' {
    Get-ModelSizeEstimate 'Qwen3-8B-GGUF' | Should Be 5.5
    Get-ModelSizeEstimate 'Qwen3-GGUF' | Should Be 0
  }
  It 'keeps only known chat models that fit' { (@(Get-ModelCandidate -Model $list -Budget 11 | ForEach-Object { $_.id }) -join ',') | Should Be 'c/Qwen3-8B-GGUF,c/Qwen3.5-9B-GGUF' }
  It 'puts the newer and bigger model first, with a score up to 100' {
    $best = @(Get-ScoredModel -Candidate @(Get-ModelCandidate -Model $list -Budget 11) -Budget 11)
    $best.Count | Should Be 2
    $best[0].id | Should Be 'c/Qwen3.5-9B-GGUF'
    ($best[0].score -gt $best[1].score -and $best[0].score -le 100) | Should Be $true
  }
  It 'writes the result in the field order the wizard reads: repository, GB, date, score, reason' {
    $line = Format-BestLine ([pscustomobject]@{ id = 'c/m-GGUF'; gb = 5.5; created = [datetime]'2026-03-04'; score = 71.5; why = 'size 20/30, new 9/25' })
    $line | Should Be 'BEST|c/m-GGUF|5.5|2026-03-04|71.5|size 20/30, new 9/25'
    $iss = [System.IO.File]::ReadAllText((Join-Path $project 'installer\ironman-jarvis.iss'))
    $reader = [regex]::Match($iss, "(?s)Pos\('BEST\|', L\) = 1.*?end;").Value
    (@([regex]::Matches($reader, '(\w+) := NextField\(L\)') | ForEach-Object { $_.Groups[1].Value }) -join ',') | Should Be 'OnlineRepo,OnlineGB,OnlineDate,OnlineWhy'
  }
}

Restore-UserProfile
