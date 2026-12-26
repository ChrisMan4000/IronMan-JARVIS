# Works with LM Studio: its window and engine, downloading (also the state of a background download), testing and loading language models.
# Used by install-jarvis.ps1, model-download.ps1, start-jarvis.ps1 and voice-engine\start.ps1. The installer wizard's helper scripts do without it.
# Dot-source it; it loads jarvis-common.ps1 itself and only defines a constant and functions.
# The download functions report through -OnStep, a script block that gets the state (downloading, testing) and a text such as "12%".
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')

$script:JarvisDefaultContext = 8192   # context size a language model is loaded with unless the HUD saved another one

function Show-LmStudioWindow([string]$App, [int]$WaitSeconds) {
  # Started through Explorer, so LM Studio (and its helper processes) do not attach to this window:
  # otherwise its log fills this window and keeps it open after Stop Jarvis. LM Studio is single-instance: a second start only shows its window.
  Start-Process explorer.exe -ArgumentList ('"{0}"' -f $App)
  Start-Sleep -Seconds $WaitSeconds
}

function Test-LmStudioWindow {
  [OutputType([bool])]
  param()
  # LM Studio can also run in the tray only, without a window
  return (@(Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0)
}

function Get-CudaDriverVersion {
  [OutputType([int])]
  param()
  # Newest CUDA the NVIDIA driver supports, as LM Studio writes it in its engines (13.5 = 13050), 0 without an NVIDIA card.
  $smi = Find-NvidiaSmi
  if (-not $smi) { return 0 }
  $report = (& $smi 2>$null) -join "`n"
  if ($report -match 'CUDA (?:UMD )?Version:\s*(\d+)\.(\d+)') { return ([int]$Matches[1] * 1000 + [int]$Matches[2] * 10) }
  return 0
}

function Select-NewestCudaEngine {
  [OutputType([string])]
  param([object[]]$Engines, [int]$Driver)
  # The best of LM Studio's CUDA engines (Name, Version, MinDriver): the newest CUDA generation the driver supports, then its newest version.
  # An engine name without a number ("nvidia-cuda-avx2") is the old CUDA 11.
  if ($Driver -le 0) { return $null }
  $ok = foreach ($e in @($Engines)) {
    if ($e.Name -notmatch '^llama\.cpp-win-x86_64-nvidia-cuda(\d*)-avx2$') { continue }
    $gen = 11; if ($Matches[1]) { $gen = [int]$Matches[1] }
    $v = $null
    if (-not [version]::TryParse([string]$e.Version, [ref]$v) -or [int]$e.MinDriver -gt $Driver) { continue }
    [pscustomobject]@{ Alias = "$($e.Name)@$($e.Version)"; Gen = $gen; Ver = $v }
  }
  return ($ok | Sort-Object Gen, Ver -Descending | Select-Object -First 1).Alias
}

function Use-NewestCudaEngine {
  # LM Studio's own engine updates can leave an older CUDA engine selected (the last one installed wins). Selects the newest installed one again.
  # True only when the engine was changed. Without an NVIDIA card nothing happens. LM Studio must be running.
  [OutputType([bool])]
  param([string]$Lms)
  $dir = Join-Path $env:USERPROFILE '.lmstudio\extensions\backends'
  $pref = Join-Path $env:USERPROFILE '.lmstudio\.internal\backend-preferences-v2.json'
  if (-not $Lms -or -not (Test-Path $pref)) { return $false }
  try {
    $driver = Get-CudaDriverVersion
    if (-not $driver) { return $false }
    $found = foreach ($d in @(Get-ChildItem $dir -Directory -Filter 'llama.cpp-win-x86_64-nvidia-cuda*' -ErrorAction SilentlyContinue)) {
      $mf = Join-Path $d.FullName 'backend-manifest.json'
      if (Test-Path $mf) { $m = Get-Content $mf -Raw | ConvertFrom-Json; [pscustomobject]@{ Name = $m.name; Version = $m.version; MinDriver = [int]$m.gpu.minimum_driver_version } }
    }
    $best = Select-NewestCudaEngine $found $driver
    $p = Get-Content $pref -Raw | ConvertFrom-Json
    $name = [string]$p.formatDefaults.gguf
    $old = "$name@$($p.versions.$name)"
    if (-not $best -or $best -eq $old) { return $false }
    & $Lms runtime select $best 2>&1 | Out-Null
    # an engine that cannot see the graphics card is no use: back to the one from before
    if ($LASTEXITCODE -ne 0 -or ((& $Lms runtime survey 2>&1) -join "`n") -notmatch '\(CUDA') {
      Write-JarvisLog "LM Studio engine $best does not work here, back to $old"
      & $Lms runtime select $old 2>&1 | Out-Null
      return $false
    }
    Write-Host "LM Studio engine: $best (was $old)" -ForegroundColor Green
    Write-JarvisLog "LM Studio engine set to $best (was $old)"
    return $true
  } catch { Write-JarvisLog "LM Studio engine check failed: $($_.Exception.Message)"; return $false }
}

function Enable-ArmLmStudioEngine {
  # ARM PCs (Snapdragon): LM Studio picks the x86 Vulkan engine, which runs emulated and is very slow (3.7 tokens/s reading the prompt on a Surface).
  # Select its ARM64 CPU engine instead (the file below is what LM Studio's runtime setting writes). LM Studio must be closed while it is written,
  # so nothing happens during a model download (LM Studio does it) or when the engine is selected already.
  if (Test-ModelDownloadActive) { Write-JarvisLog 'ARM engine of LM Studio not checked: a model download is running'; return }
  $engines = Join-Path $env:USERPROFILE '.lmstudio\extensions\backends'
  $versions = @(Get-ChildItem $engines -Directory -Filter 'llama.cpp-win-arm64-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name -replace '^llama\.cpp-win-arm64-', '' })
  if (-not $versions.Count) { return }
  # 2.54.0 is the one that worked on a Surface; the newest ARM engine failed its hardware survey there
  if ($versions -contains '2.54.0') { $version = '2.54.0' } else { $version = ($versions | Sort-Object { [version]$_ } | Select-Object -First 1) }
  $preferencesFile = Join-Path $env:USERPROFILE '.lmstudio\.internal\backend-preferences-v2.json'
  try {
    $current = $null
    if (Test-Path $preferencesFile) { try { $current = Get-Content $preferencesFile -Raw | ConvertFrom-Json } catch { $current = $null } }
    if ($current.formatDefaults.gguf -eq 'llama.cpp-win-arm64' -and $current.versions.'llama.cpp-win-arm64' -eq $version) { return }
    Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2   # LM Studio may still write the file while it closes, so it is read again below
    $preferences = [ordered]@{ formatDefaults = [ordered]@{}; versions = [ordered]@{} }
    if (Test-Path $preferencesFile) {
      try {
        $old = Get-Content $preferencesFile -Raw | ConvertFrom-Json
        if ($old.formatDefaults) { $old.formatDefaults.PSObject.Properties | ForEach-Object { $preferences.formatDefaults[$_.Name] = $_.Value } }
        if ($old.versions) { $old.versions.PSObject.Properties | ForEach-Object { $preferences.versions[$_.Name] = $_.Value } }
      } catch { Write-JarvisLog "LM Studio engine settings not readable, written fresh: $($_.Exception.Message)" }
    }
    $preferences.formatDefaults['gguf'] = 'llama.cpp-win-arm64'; $preferences.versions['llama.cpp-win-arm64'] = $version
    [System.IO.File]::WriteAllText($preferencesFile, ($preferences | ConvertTo-Json -Depth 5), $JarvisUtf8)
    Write-Host "  ARM PC: LM Studio engine set to llama.cpp-win-arm64 $version (much faster than the emulated x86 engine)." -ForegroundColor Green
  } catch { Write-Host "  Could not select the ARM engine: $($_.Exception.Message). In LM Studio: Runtime > GGUF > CPU llama.cpp (Windows ARM)." -ForegroundColor Yellow }
}

function Enable-LmsCommand {
  # A fresh LM Studio creates its command line tool only after it has been started once.
  # Starts it for that, waits up to 90 s and closes it again (start-jarvis.ps1 opens the real window later).
  $app = Get-LmStudioApp
  if (-not $app) { return }
  Write-Host "  Starting LM Studio once so it creates its command line tool (waiting up to 90 s)..." -ForegroundColor Cyan
  Start-Process $app
  $tool = "$env:USERPROFILE\.lmstudio\bin\lms.exe"
  for ($w = 0; $w -lt 45 -and -not (Test-Path $tool); $w++) { Start-Sleep -Seconds 2 }
  if (Test-Path $tool) {
    & $tool bootstrap 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-JarvisLog "lms bootstrap ended with code $LASTEXITCODE" }
  }
  Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Stop-Process -Force
}

function Get-SavedModel {
  [OutputType([string])]
  param()
  # the model Jarvis uses, written by the installer and the HUD; '' = none
  return "$(Get-Content $JarvisModelFile -Raw -ErrorAction SilentlyContinue)".Trim()
}

function Get-SavedContext {
  [OutputType([int])]
  param([string]$Id)
  # context size the HUD saved for this model (else the default)
  $c = $JarvisDefaultContext
  $f = Join-Path $JarvisConfigDir 'hud-model-settings.json'
  if (Test-Path $f) {
    try {
      $pr = (Get-Content $f -Raw | ConvertFrom-Json).PSObject.Properties[$Id]
      if ($pr -and $pr.Value.context) { $c = [int]$pr.Value.context }
    } catch { Write-JarvisLog "saved model settings not readable ($f): $($_.Exception.Message)" }
  }
  return $c
}

function Get-LmsLoadArgument {
  [OutputType([string])]
  param()
  # Extra arguments for 'lms load'. Without an NVIDIA card (processor only) one slot, so the long Jarvis prompt stays cached between questions:
  # with LM Studio's 4 slots it is read again from scratch, minutes per answer. Callers wrap the call in @( ) to always get a list.
  if (-not (Find-NvidiaSmi)) { return '--parallel', '1' }
}

function Import-LanguageModel([string]$Lms, [string]$Model, [int]$Context = 0, [switch]$UnloadOthers) {
  # Loads a model into memory, without -Context in the size the HUD saved for it; -UnloadOthers empties the memory first. Returns nothing: 'lms' only shows its progress bar when its output is not
  # captured, so call this on a line of its own and check $LASTEXITCODE or Test-ModelLoaded afterwards.
  if ($Context -le 0) { $Context = Get-SavedContext $Model }
  if ($UnloadOthers) { & $Lms unload --all 2>&1 | Out-Null }
  $extra = @(Get-LmsLoadArgument)
  & $Lms load $Model -c $Context -y @extra
}

function Test-ModelLoaded {
  [OutputType([bool])]
  param([string]$Model)
  return (@(Get-LoadedModel | ForEach-Object { $_.id }) -contains $Model)
}

function Test-ModelToolCall {
  [OutputType([bool])]
  param([string]$Lms, [string]$Key)
  # loads the model and asks one question that needs a tool; true when the model answers with the tool call
  & $Lms server start 2>&1 | Out-Null   # the chat test needs LM Studio's server (port 1234)
  if ($LASTEXITCODE -ne 0) { Write-JarvisLog "lms server start ended with code $LASTEXITCODE" }
  Start-Sleep -Seconds 3
  & $Lms load $Key -c 4096 -y 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-JarvisLog "tool-call test: $Key did not load (code $LASTEXITCODE)"; return $false }
  $ok = $false
  try {
    $body = @{ model = $Key; temperature = 0; max_tokens = 200; tool_choice = 'auto'
      messages = @(@{ role = 'user'; content = 'What is the weather in Paris right now? Use the tool.' })
      tools = @(@{ type = 'function'; function = @{ name = 'get_weather'; description = 'Get the current weather of a city'; parameters = @{ type = 'object'; properties = @{ city = @{ type = 'string' } }; required = @('city') } } }) } | ConvertTo-Json -Depth 8
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$JarvisLmStudioPort/v1/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 240
    $ok = [bool]($r.choices[0].message.tool_calls -and "$($r.choices[0].message.tool_calls[0].function.name)" -eq 'get_weather')
  } catch { Write-Host "  Test error: $($_.Exception.Message)" -ForegroundColor Yellow; Write-JarvisLog "tool-call test of ${Key}: $($_.Exception.Message)" }
  & $Lms unload $Key 2>&1 | Out-Null   # only the tested model: another model that Jarvis uses stays loaded
  return $ok
}

function Get-ProgressPercent {
  [OutputType([string])]
  param([string]$Line)
  # the last percentage in a line of 'lms get', '' when there is none
  $all = [regex]::Matches($Line, '(\d{1,3}(?:\.\d+)?)\s?%')
  if ($all.Count -eq 0) { return '' }
  return $all[$all.Count - 1].Groups[1].Value
}

function Invoke-LmsGet {
  [OutputType([int])]
  param([string]$Lms, [string]$Source, [string[]]$ExtraArg = @(), [scriptblock]$OnStep)
  # 'lms get' with the download percentage passed on, at most every 3 seconds. Returns the exit code.
  $last = @{ Percent = ''; Time = Get-Date }
  & $Lms get $Source @ExtraArg -y 2>&1 | ForEach-Object {
    $percent = Get-ProgressPercent "$_"
    if ($percent -and $percent -ne $last.Percent -and ((Get-Date) - $last.Time).TotalSeconds -ge 3) {
      & $OnStep 'downloading' "$percent%" | Out-Null
      $last.Percent = $percent; $last.Time = Get-Date
    }
  }
  return $LASTEXITCODE
}

function Select-GgufFile {
  [OutputType([pscustomobject])]
  param([object[]]$File)
  # The .gguf file to take out of a Hugging Face repository (rfilename, size): a 4-bit version if there is one, else the smallest.
  # $null when there is no usable one.
  $usable = @($File | Where-Object { "$($_.rfilename)" -match $JarvisGgufFilePattern })
  foreach ($type in 'Q4_K_M', 'Q4_K_S', 'Q4_0', 'QAT', 'Q5_K_M', 'Q6_K', 'Q8_0') {
    $hit = $usable | Where-Object { "$($_.rfilename)" -match $type } | Select-Object -First 1
    if ($hit) { return $hit }
  }
  return ($usable | Sort-Object size | Select-Object -First 1)
}

function Save-HuggingFaceModel {
  [OutputType([bool])]
  param([string]$RepoId, [scriptblock]$OnStep)
  # One .gguf file straight from Hugging Face into LM Studio's models folder, for brand-new models that LM Studio's catalog does not list yet.
  # curl.exe is part of Windows 10/11; -C - continues a stopped download. Returns true when the file is complete.
  try {
    $info = Invoke-RestMethod -Uri "https://huggingface.co/api/models/${RepoId}?blobs=true" -TimeoutSec 30
    $pick = Select-GgufFile $info.siblings
    if (-not $pick) { return $false }
    $dir = Join-Path $env:USERPROFILE ('.lmstudio\models\' + ($RepoId -replace '/', '\'))
    New-Item -ItemType Directory -Force $dir | Out-Null
    $dest = Join-Path $dir "$($pick.rfilename)"
    $total = [double]$pick.size
    $curlArgs = '-L', '-C', '-', '--fail', '-s', '-o', "`"$dest`"", "https://huggingface.co/$RepoId/resolve/main/$($pick.rfilename)"
    $curl = Start-Process curl.exe -ArgumentList $curlArgs -WindowStyle Hidden -PassThru
    $null = $curl.Handle   # Windows PowerShell 5 only keeps the exit code when the handle was opened right away
    while (-not $curl.HasExited) {
      Start-Sleep -Seconds 3
      if ($total -gt 0 -and (Test-Path $dest)) { & $OnStep 'downloading' ('{0:N0}%' -f ([math]::Min(99, (Get-Item $dest).Length * 100 / $total))) | Out-Null }
    }
    if ($curl.ExitCode -ne 0) { Write-JarvisLog "curl download of $RepoId/$($pick.rfilename) ended with code $($curl.ExitCode)"; return $false }
    return ((Get-Item $dest).Length -ge $total * 0.99)
  } catch { Write-JarvisLog "direct Hugging Face download of $RepoId failed: $($_.Exception.Message)"; return $false }
}

function Get-NewModelKey {
  [OutputType([string])]
  param([string]$Lms, [string[]]$Before, [string[]]$Known = @())
  # The LM Studio key of the first model that was not there before (or is one of the Known keys), $null when there is none.
  return (Get-DownloadedModelOrNone $Lms | Where-Object { $Known -contains $_.modelKey -or $Before -notcontains $_.modelKey } | Select-Object -First 1).modelKey
}

function Get-RepoModelKey {
  [OutputType([string])]
  param([object[]]$Model, [string]$RepoId)
  # The LM Studio keys of the models (from Get-DownloadedModel) that came from this Hugging Face repository; their path starts with "owner/name/".
  # Callers wrap the call in @( ) to always get a list.
  foreach ($m in $Model) { if ("$($m.path)".Replace('\', '/').StartsWith("$RepoId/", [StringComparison]::OrdinalIgnoreCase)) { $m.modelKey } }
}

function Get-ModelBeforeDownload {
  [OutputType([pscustomobject])]
  param([string]$Lms)
  # The models that are there before a download; the new one is found by comparing with them, so without this list an older model could be
  # taken for it. LM Studio may still be waking up: asked twice, then it throws. Callers wrap the call in @( ) to always get a list.
  try { return (Get-DownloadedModel $Lms) } catch { Write-JarvisLog "$($_.Exception.Message), asking once more" }
  Start-Sleep -Seconds 5
  return (Get-DownloadedModel $Lms)
}

function Install-OnlineModel {
  [OutputType([string])]
  param([string]$Lms, [string]$RepoId, [scriptblock]$OnStep)
  # Downloads a model found by model-search.ps1 and tests it for tool calls. Returns its LM Studio key, or $null (the caller then uses its normal choice).
  if (-not (Test-RepoId $RepoId)) { Write-JarvisLog "not a Hugging Face repository, not downloaded: $RepoId"; return $null }
  try { $present = @(Get-ModelBeforeDownload $Lms) } catch { Write-JarvisLog "$RepoId not downloaded: $($_.Exception.Message)"; return $null }
  $before = @($present | ForEach-Object { $_.modelKey })
  $known = @(Get-RepoModelKey -Model $present -RepoId $RepoId)   # there already: no new key will appear
  & $OnStep 'downloading' 'starting' | Out-Null
  # lms get reads "owner/name" as an LM Studio Hub name; a Hugging Face repo needs its full address
  [void](Invoke-LmsGet -Lms $Lms -Source "https://huggingface.co/$RepoId" -ExtraArg '--gguf' -OnStep $OnStep)
  $key = Get-NewModelKey -Lms $Lms -Before $before -Known $known
  if (-not $key) {
    Write-JarvisLog "lms get could not download $RepoId, trying the file directly from Hugging Face"
    if (Save-HuggingFaceModel -RepoId $RepoId -OnStep $OnStep) { Start-Sleep -Seconds 2; $key = Get-NewModelKey -Lms $Lms -Before $before }
  }
  if (-not $key) { Write-JarvisLog "online model $RepoId not downloaded"; return $null }
  & $OnStep 'testing' "testing $key for tool calls" | Out-Null
  if (Test-ModelToolCall $Lms $key) { return $key }
  Write-JarvisLog "online model $key failed the tool-call test"
  return $null
}

function Install-TierModel {
  [OutputType([string])]
  param([string]$Lms, [pscustomobject]$Tier, [scriptblock]$OnStep)
  # Downloads one of the sizes in $JarvisModelTiers. Returns its LM Studio key, or $null when it is not there afterwards.
  try { $before = @(Get-ModelBeforeDownload $Lms | ForEach-Object { $_.modelKey }) } catch { Write-JarvisLog "$($Tier.Id) not downloaded: $($_.Exception.Message)"; return $null }
  & $OnStep 'downloading' 'starting' | Out-Null
  $code = Invoke-LmsGet -Lms $Lms -Source $Tier.Id -OnStep $OnStep
  if ($code -ne 0) { Write-JarvisLog "lms get $($Tier.Id) ended with code $code" }
  return (Get-NewModelKey -Lms $Lms -Before $before -Known $Tier.Id, $Tier.Key)
}

# The background download (tools\model-download.ps1) keeps its state in %USERPROFILE%\.openjarvis\model-download.txt as one line,
# "<state>|<text>|<process id>|<target>"; state = downloading, testing, loading, done or failed. Only these three functions know that format.
function Write-ModelDownloadState([string]$State, [string]$Text, [string]$Target) {
  $line = '{0}|{1}|{2}|{3}' -f $State, ($Text -replace '[\r\n|]', ' '), $PID, $Target
  try { [System.IO.File]::WriteAllText($JarvisDownloadStateFile, $line, $JarvisUtf8) } catch { Write-JarvisLog "download state not writable: $($_.Exception.Message)" }
}

function Get-ModelDownloadState {
  [OutputType([pscustomobject])]
  param()
  # the last state of the background model download, $null when there is none
  if (-not (Test-Path $JarvisDownloadStateFile)) { return $null }
  $raw = Get-Content $JarvisDownloadStateFile -Raw -ErrorAction SilentlyContinue
  if (-not $raw) { return $null }
  $p = ($raw -split "`n")[0].Trim() -split '\|'
  if ($p.Count -lt 2) { return $null }
  $alive = $false
  if ($p.Count -ge 3 -and $p[2] -match '^\d+$') { $alive = [bool](Get-Process -Id ([int]$p[2]) -ErrorAction SilentlyContinue) }
  $target = ''; if ($p.Count -ge 4) { $target = $p[3] }
  return [pscustomobject]@{ State = $p[0]; Text = $p[1]; Alive = $alive; Target = $target }
}

function Test-ModelDownloadActive {
  [OutputType([bool])]
  param()
  # true while the background model download is still running (it needs LM Studio to stay open)
  $s = Get-ModelDownloadState
  return [bool]($s -and $s.Alive -and $s.State -in 'downloading', 'testing', 'loading')
}
