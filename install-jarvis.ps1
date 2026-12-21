# IronMan J.A.R.V.I.S. installer for Windows 11 (Windows PowerShell 5, normal non-admin window).
# Run it from inside the cloned folder:
#   powershell -ExecutionPolicy Bypass -File .\install-jarvis.ps1
# It asks before every optional part (Hue, Tado, wake word, document search, fan monitor, web search key). Run it again any time; finished parts are skipped.
# Honest note: written from a working setup, NOT yet tested on a freshly wiped PC. Read the output of each step.
# The Windows installer (.exe) runs this script with -FromWizard: no questions, the answers come from the parameters below
# (the fan monitor's question is then Windows' own administrator prompt: answering No skips it).
# Exit codes: 0 = done, 1 = a required step failed, 10 = new programs were installed, start the script again in a fresh window.
param(
  [switch]$FromWizard,
  [switch]$WantHue, [string]$HueIp = '',
  [switch]$WantSonos, [string]$SonosIp = '',
  [switch]$WantTado, [switch]$WantWake, [switch]$WantRag,
  [string]$RagDocsDir = '', [string]$RagIndexDir = '',   # Big RAG: folder with your documents and folder for the search index (wizard page)
  [int]$ModelTier = 0,          # 1-3 = download that size ($JarvisModelTiers in tools\jarvis-common.ps1), 0 = none
  [string]$ModelId = '',        # an LM Studio model that is already installed
  [string]$OnlineModel = '',    # optional: Hugging Face repo found by tools\model-search.ps1 (tested after the download; on failure the choice above is used)
  [string]$WhisperModel = '',   # speech recognition size: tiny|base|small|medium|large-v3 (empty = recommended for this PC, see tools\voice-setup.ps1)
  [string]$TtsChoice = '',      # voice: kokoro|chatterbox (= Multilingual V3)|chatterbox-v2|chatterbox-turbo (English only)|live (Qwen live voice only) (empty = kokoro; plain PowerShell use asks)
  [string]$VoiceClip = '',      # optional clip of your OWN voice for Chatterbox
  [string]$City = '',           # home city for the HUD weather (tools\set-home-city.ps1); empty = keep / ask in plain PowerShell
  [string]$ApiProvider = '',    # anthropic|openai|google|other = the AI runs at that provider instead of LM Studio
[string]$ApiModel = '',       # the model name at that provider, for example claude-sonnet-4.5
[string]$ApiBaseUrl = '',     # only for ApiProvider 'other': the web address of its OpenAI-compatible API
[string]$WebSearchEngine = '',# firecrawl|tavily|duckduckgo|youcom|serply (empty = no web search)
[switch]$WantOxxify, [string]$OxxifyIp = '',
[switch]$WantLiveVoice,       # optional live voice engine (tools\voice-engine, NVIDIA only, about 16 GB download)
[switch]$WantMood,            # Jarvis reads your mood from your voice (part of the live voice engine; 2 GB model at the first start)
[switch]$WantOpenDevice, [string]$OpenName = '', [string]$OpenAddr = '', [string]$OpenWhat = '',
[string]$StatusFile = ''      # the wizard reads progress lines from this file
)
$ErrorActionPreference = 'Continue'
$Repo = $PSScriptRoot
# a clone inside C:\Windows (an administrator window starts in system32) breaks installs and cannot be written to normally
if ($Repo -like "$env:windir*") { Write-Host "ERROR: this folder is inside C:\Windows. Open a NORMAL (not administrator) PowerShell, run: cd $env:USERPROFILE ; then clone and run the script again." -ForegroundColor Red; exit 1 }
if (-not (Test-Path "$Repo\start-jarvis.ps1")) { Write-Host "Run this script from the IronMan-JARVIS folder." -ForegroundColor Red; exit 1 }
. (Join-Path $Repo 'tools\jarvis-common.ps1')
$Cfg  = $JarvisConfigDir
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$StepCount = 10   # the wizard's progress bar has 10 steps; the console shows the same numbers
$UseCloud = ($ApiProvider -ne '')   # wizard page "Where the AI runs": the AI answers at an AI provider over the internet

# ---------- helpers ----------
function Get-Consent([string]$Question) { if ($FromWizard) { return $true }; return (Read-YesNo $Question) }
function Write-InstallStep([int]$Step, [string]$Text) {
  # the same step number and text for the console and for the wizard's progress bar
  Write-Host ""; Write-Host "[$Step/$StepCount] $Text" -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP $Step|$Text"
}
function Exit-Install([string]$Reason) {
  # a required step failed: tell the wizard and end with exit code 1
  Write-Host "ERROR: $Reason" -ForegroundColor Red
  Write-WizardLine $StatusFile "FAIL|$Reason"
  if ($FromWizard) { try { Stop-Transcript | Out-Null } catch { Write-JarvisLog "install log not stopped: $($_.Exception.Message)" } }
  exit 1
}
function Test-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
function Write-CheckResult([string]$Name, [bool]$Ok, [string]$Hint) {
  if ($Ok) { Write-Host "  OK       $Name" -ForegroundColor Green }
  else     { Write-Host "  MISSING  $Name   ($Hint)" -ForegroundColor Yellow }
}
function Save-SonosIp([string]$Ip) {
# remembers the Sonos speaker address (user variable SONOS_IP); the speaker is controlled directly in the home network, no login needed
if ($Ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Write-Host "That does not look like an IP address. Skipped Sonos; run this script again." -ForegroundColor Yellow; return }
[Environment]::SetEnvironmentVariable('SONOS_IP', $Ip, 'User')
$env:SONOS_IP = $Ip
Write-Host "Sonos address saved." -ForegroundColor Green
}

function Connect-HueBridge([string]$Ip) {
  # asks the Hue bridge for an app key (the round button on the bridge must have been pressed in the last 30 seconds)
  if ($Ip -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { Write-Host "That does not look like an IP address. Skipped Hue; run this script again." -ForegroundColor Yellow; return }
  [Environment]::SetEnvironmentVariable('HUE_BRIDGE_IP', $Ip, 'User')
  try { [System.IO.File]::WriteAllText("$Cfg\hue-ip.txt", $Ip, $Utf8) } catch { Write-JarvisLog "could not save the Hue address: $($_.Exception.Message)" }   # the installer wizard pre-fills the address from this after a reinstall
  if ($FromWizard -and (Test-Path "$Cfg\hue-key.txt")) { Write-Host "Hue key already saved."; return }
  if (-not $FromWizard) { Read-Host "Press the round button on top of the Hue bridge, THEN press Enter here" | Out-Null }
  try {
    $r = Invoke-RestMethod -Method Post -Uri "http://$Ip/api" -Body '{"devicetype":"ironman_jarvis#pc"}' -ContentType 'application/json'
    if ($r[0].success) { [System.IO.File]::WriteAllText("$Cfg\hue-key.txt", $r[0].success.username, $Utf8); Write-Host "Hue key saved (stays on this PC only)." -ForegroundColor Green }
    else { Write-Host "Bridge answered: $($r | ConvertTo-Json -Compress)  (did you press the button in time? run this script again)" -ForegroundColor Yellow }
  } catch { Write-Host "Could not reach the bridge at $Ip ($($_.Exception.Message)). Check the address and run this script again." -ForegroundColor Yellow }
}

# ---------- language model helpers (step 6) ----------
function Enable-ArmLmStudioEngine([string]$Lms) {
  # ARM PCs (Snapdragon): LM Studio picks the x86 Vulkan engine, which runs emulated and is very slow (3.7 tokens/s reading the prompt on a Surface).
  # Select its ARM64 CPU engine instead (the file below is what LM Studio's runtime setting writes). LM Studio must be closed while it is written.
  $bk = Join-Path $env:USERPROFILE '.lmstudio\extensions\backends'
  $vers = @(Get-ChildItem $bk -Directory -Filter 'llama.cpp-win-arm64-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name -replace '^llama\.cpp-win-arm64-', '' })
  if (-not $vers.Count) { return }
  # 2.54.0 is the one that worked on a Surface; the newest ARM engine failed its hardware survey there
  if ($vers -contains '2.54.0') { $ver = '2.54.0' } else { $ver = ($vers | Sort-Object { [version]$_ } | Select-Object -First 1) }
  try {
    Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Seconds 2
    $pf = Join-Path $env:USERPROFILE '.lmstudio\.internal\backend-preferences-v2.json'
    $o = [ordered]@{ formatDefaults = [ordered]@{}; versions = [ordered]@{} }
    if (Test-Path $pf) {
      try {
        $j = Get-Content $pf -Raw | ConvertFrom-Json
        if ($j.formatDefaults) { $j.formatDefaults.PSObject.Properties | ForEach-Object { $o.formatDefaults[$_.Name] = $_.Value } }
        if ($j.versions) { $j.versions.PSObject.Properties | ForEach-Object { $o.versions[$_.Name] = $_.Value } }
      } catch { Write-JarvisLog "LM Studio engine settings not readable, written fresh: $($_.Exception.Message)" }
    }
    $o.formatDefaults['gguf'] = 'llama.cpp-win-arm64'; $o.versions['llama.cpp-win-arm64'] = $ver
    [System.IO.File]::WriteAllText($pf, ($o | ConvertTo-Json -Depth 5), $Utf8)
    Write-Host "  ARM PC: LM Studio engine set to llama.cpp-win-arm64 $ver (much faster than the emulated x86 engine)." -ForegroundColor Green
  } catch { Write-Host "  Could not select the ARM engine: $($_.Exception.Message). In LM Studio: Runtime > GGUF > CPU llama.cpp (Windows ARM)." -ForegroundColor Yellow }
}
function Get-OnlineModel([string]$Lms, [string]$RepoId) {
  # downloads a newer model found online (Hugging Face) and tests it for tool calls; returns its LM Studio key, or $null (the normal choice is used then)
  $before = @(Get-LlmModel $Lms | ForEach-Object { $_.modelKey })
  Write-Host "  Downloading $RepoId (newest model found online, can take a while)..." -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP 6|Downloading $RepoId (found online). This can take a very long time, please wait"
  # lms get reads "owner/name" as an LM Studio Hub name; a Hugging Face repo needs its full address
  $source = if ($RepoId -match '^https?://') { $RepoId } else { "https://huggingface.co/$RepoId" }
  & $Lms get $source --gguf -y 2>&1 | ForEach-Object { Write-Host "    $_" }
  $new = @(Get-LlmModel $Lms | Where-Object { $before -notcontains $_.modelKey } | Select-Object -First 1)
  if ($new.Count -eq 0) {
    Write-Host "  Could not confirm the download of $RepoId. Using the normal choice instead." -ForegroundColor Yellow
    Write-JarvisLog "online model $RepoId not downloaded (lms get $source)"
    return $null
  }
  $key = $new[0].modelKey
  Write-Host "  Testing $key (can it call tools?)..." -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP 6|Testing $key (one quick tool-call test)"
  if (Test-ModelToolCall $Lms $key) { Write-Host "  $key passed the tool-call test." -ForegroundColor Green; return $key }
  Write-Host "  $key did not pass the tool-call test. Using the normal choice instead (the downloaded model stays in LM Studio)." -ForegroundColor Yellow
  Write-JarvisLog "online model $key failed the tool-call test"
  return $null
}
function Find-OnlineModel {
  # console only: asks whether to look online, runs tools\model-search.ps1 and asks again before using the result
  $ms = Join-Path $Repo 'tools\model-search.ps1'
  if (-not (([string](Read-Host "  Optional: look online for a newer model that fits your PC? (y/N)")).Trim() -match '^[yY]')) { return '' }
  $tmpO = Join-Path $env:TEMP 'jarvis-models-online.txt'; Remove-Item $tmpO -Force -ErrorAction SilentlyContinue
  & $ms -Out $tmpO
  $bl = @(); if (Test-Path $tmpO) { $bl = @(Get-Content $tmpO | Where-Object { $_ -like 'BEST|*' }) }
  if ($bl.Count -eq 0) { Write-Host "  Nothing suitable found (or no internet). Continuing with the normal choice." -ForegroundColor Yellow; return '' }
  $bp = $bl[0] -split '\|'
  Write-Host ("   Found: {0}  (about {1} GB, added {2})" -f $bp[1], $bp[2], $bp[3])
  if (([string](Read-Host "  Use it? It is tested after the download and the normal choice is used if the test fails (y/N)")).Trim() -match '^[yY]') { return $bp[1] }
  return ''
}
function Select-InstalledModel($Models) {
  # console only: picks one of the models already in LM Studio; returns its key, or $null for 'download a new one'
  Write-Host "  Models already in LM Studio:"
  for ($i = 0; $i -lt $Models.Count; $i++) { Write-Host ("   {0}) {1}  ({2:N1} GB)" -f ($i + 1), $Models[$i].modelKey, ($Models[$i].sizeBytes / 1GB)) }
  Write-Host "   0) download a new model instead"
  $n = ([string](Read-Host "  Which model should Jarvis use? (number, Enter = 1)")).Trim()
  if ($n -eq '') { $n = '1' }
  if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $Models.Count) { return $Models[[int]$n - 1].modelKey }
  return $null
}
function Save-ModelTier([string]$Lms, [int]$WizardTier) {
  # recommends a size from the graphics memory, downloads the chosen tier and returns its LM Studio key (or $null).
  # WizardTier: the size chosen in the wizard (0 = none); in the console the user is asked.
  $hw = Get-HardwareInfo
  $rec = (Get-RecommendedModelTier $hw.Vram).Tier
  Write-Host ("  Your PC: GPU memory {0} GB, RAM {1} GB" -f $hw.Vram, $hw.Ram)
  foreach ($t in $JarvisModelTiers) {
    $mark = ''; if ($t.Tier -eq $rec) { $mark = '   <-- recommended for your PC' }
    Write-Host ("   {0}) about {1} GB  {2} - {3}{4}" -f $t.Tier, $t.Gb, $t.Id, $t.Note, $mark)
  }
  if ($FromWizard) { $answer = "$WizardTier" }
  else { $answer = ([string](Read-Host "  Which one should I download? (1-$($JarvisModelTiers.Count), Enter = $rec, s = skip)")).Trim(); if ($answer -eq '') { $answer = "$rec" } }
  $tier = $JarvisModelTiers | Where-Object { "$($_.Tier)" -eq $answer } | Select-Object -First 1
  if (-not $tier) { Write-Host "  Skipped. Download a model in LM Studio yourself, or run this script again."; return $null }
  $beforeKeys = @(Get-LlmModel $Lms | ForEach-Object { $_.modelKey })
  Write-Host "  Downloading $($tier.Id) (about $($tier.Gb) GB, can take a while)..." -ForegroundColor Cyan
  if ($FromWizard) {
    Write-WizardLine $StatusFile "STEP 6|Downloading $($tier.Id) (about $($tier.Gb) GB). This can take a very long time, please wait"
    $script:lastP = ''; $script:lastT = Get-Date
    & $Lms get $tier.Id -y 2>&1 | ForEach-Object {
      $s = "$_"; $pm = [regex]::Matches($s, '(\d{1,3}(?:\.\d+)?)\s?%')
      if ($pm.Count -gt 0) {
        $p = $pm[$pm.Count - 1].Groups[1].Value
        if ($p -ne $script:lastP -and ((Get-Date) - $script:lastT).TotalSeconds -ge 2) { Write-WizardLine $StatusFile "STEP 6|Downloading $($tier.Id): $p% (this can take a very long time, please wait)"; $script:lastP = $p; $script:lastT = Get-Date }
      } else { Write-Host "    $s" }
    }
  } else { & $Lms get $tier.Id -y }
  Write-Host "  lms get finished with code $LASTEXITCODE"
  # a Hugging Face id gets another model key in LM Studio: find the new one
  $newK = @(Get-LlmModel $Lms | Where-Object { $_.modelKey -eq $tier.Id -or $_.modelKey -eq $tier.Key -or ($beforeKeys -notcontains $_.modelKey) } | Select-Object -First 1)
  if ($newK.Count -gt 0) { return $newK[0].modelKey }
  Write-Host "  Could not confirm the download. Try by hand: lms get $($tier.Id)   (or search in the LM Studio app), then run this script again." -ForegroundColor Yellow
  return $null
}

function New-JarvisShortcuts {
  # the two desktop icons; made right after the packages are installed so Jarvis can be started while the language model still downloads
  $ws = New-Object -ComObject WScript.Shell
  $desk = [Environment]::GetFolderPath('Desktop')
  foreach ($sc in @(
      @{ Name = 'Jarvis';      Script = 'start-jarvis.ps1';       Icon = 'assets\jarvis.ico';      Args = '-ExecutionPolicy Bypass -WindowStyle Minimized -File' },
      @{ Name = 'Stop Jarvis'; Script = 'tools\stop-jarvis.ps1'; Icon = 'assets\jarvis-stop.ico'; Args = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File' })) {
    $s = $ws.CreateShortcut("$desk\$($sc.Name).lnk")
    $s.TargetPath = "powershell.exe"
    $s.Arguments = "$($sc.Args) `"$Repo\$($sc.Script)`""
    $s.WorkingDirectory = $Repo
    $ico = Join-Path $Repo $sc.Icon
    if (Test-Path $ico) { $s.IconLocation = $ico } else { $s.IconLocation = "powershell.exe,0" }   # J.A.R.V.I.S. icons for the desktop shortcuts
    $s.Save()
  }
}

New-Item -ItemType Directory -Force $Cfg | Out-Null
if ($FromWizard) { try { Start-Transcript -Path (Join-Path $Cfg 'install-log.txt') -Append | Out-Null } catch { Write-JarvisLog "install log not started: $($_.Exception.Message)" } }
Set-Location $Repo

# Wizard: pair with the Hue bridge FIRST (the button press is only valid for about 30 seconds)
if ($FromWizard -and $WantHue) { Write-InstallStep 1 "Philips Hue: pairing with the bridge"; Connect-HueBridge $HueIp }

# ---------- 1. programs ----------
Write-InstallStep 1 "Checking and installing programs (Git, uv, Node.js, Rust, Windows Terminal, LM Studio)"
# Programs installed by an earlier run are in the registry PATH, but a process started from an old parent (the wizard) still has the OLD PATH.
# Without this refresh the checks below fail again and again and step 1 never ends (fresh-PC bug report 2026-11-17).
function Update-SessionPath { $env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path }
Update-SessionPath
function Get-MissingPrograms {
  $m = @()
  if (-not (Test-Command git))    { $m += 'Git.Git' }
  if (-not (Test-Command uv))     { $m += 'astral-sh.uv' }
  if (-not (Test-Command node))   { $m += 'OpenJS.NodeJS' }
  if (-not (Test-Command rustup)) { $m += 'Rustlang.Rustup' }
  if (-not (Test-Command wt))     { $m += 'Microsoft.WindowsTerminal' }
  if ((-not $UseCloud) -and (-not (Get-LmStudioApp))) { $m += 'ElementLabs.LMStudio' }   # the APP must exist: a leftover ~\.lmstudio folder does not count. Not installed when the AI runs at a provider.
  return $m
}
$need = @(Get-MissingPrograms)
if ($need.Count -gt 0) {
  Write-Host "Missing programs: $($need -join ', ')" -ForegroundColor Yellow
  if (-not (Get-Consent "Install them now with winget?")) { Write-Host "Install them yourself, then run this script again."; exit 1 }
  # winget codes that mean "fine": 0 ok, -1978335189 (no newer version), -1978335135 (already installed), 3010 / 1641 (installed, restart pending)
  $wingetOk = @(0, -1978335189, -1978335135, 3010, 1641)
  foreach ($i in $need) {
    winget install --id $i -e --accept-package-agreements --accept-source-agreements
    if ($wingetOk -notcontains $LASTEXITCODE) { Write-JarvisLog "winget install $i ended with code $LASTEXITCODE" }   # the re-check below decides if it really failed
  }
  Update-SessionPath
  $need = @(Get-MissingPrograms)
  if ($need.Count -gt 0) {
    Write-Host "Not found yet after the install: $($need -join ', '). Restarting the setup so Windows picks them up." -ForegroundColor Yellow
    if ($FromWizard) { Write-WizardLine $StatusFile 'RERUN|programs installed'; exit 10 }   # the wizard starts this script again in a fresh process
    Write-Host "Close this PowerShell, open a NEW one (so the new programs are found) and run this script again." -ForegroundColor Yellow
    exit 10
  }
}
Write-Host "All programs found." -ForegroundColor Green

# ---------- 2. options and settings file ----------
Write-InstallStep 2 "Writing your settings file"
if ($FromWizard) { $useHue = [bool]$WantHue; $useTado = [bool]$WantTado; $useWake = [bool]$WantWake; $useSonos = [bool]$WantSonos }
else {
  $useHue  = Get-Consent "Use Philips Hue Smart Lights? (https://www.philips-hue.com/en-us/explore-hue)"
  $useTado = Get-Consent "Use Tado Smart Heating? (https://www.tado.com/en)"
  $useSonos = Get-Consent "Use a Sonos speaker or soundbar? (https://www.sonos.com)"
  $useWake = Get-Consent "Set up the wake word 'Hey Jarvis' (openWakeWord, https://github.com/dscripka/openWakeWord ; own Python environment, a few minutes)?"
}
$cfgFile = "$Cfg\config.toml"
if (-not (Test-Path $cfgFile)) { Copy-Item "$Repo\config.example.toml" $cfgFile }
$c = [System.IO.File]::ReadAllText($cfgFile, [System.Text.Encoding]::UTF8)
$unused = @()
if (-not $useHue)  { $unused += 'hue', 'hue_lights', 'hue_set', 'hue_light_list', 'hue_all_set', 'hue_light' }
if (-not $useTado) { $unused += 'tado_heating' }
if (-not $useSonos) { $unused += 'sonos_control' }
if (-not $WantOxxify) { $unused += 'oxxify_vent' }
# v1.64: one "hue" tool instead of five; a settings file from an older version still lists the old names
if ($useHue -and $c -notmatch '"hue"' -and $c -match '"hue_lights"') { $c = $c -replace '"hue_lights"', '"hue"'; $unused += 'hue_set', 'hue_light_list', 'hue_all_set', 'hue_light' }
[System.IO.File]::WriteAllText($cfgFile, (Get-TomlWithoutListItem $c $unused), $Utf8)
Write-Host "Settings file: $cfgFile (analytics are OFF in it)" -ForegroundColor Green
# Where the AI runs. "cloud" is the engine in src\openjarvis\engine\cloud.py (OpenAI, Anthropic, Google and more);
# the model name and the engine are also written as plain files, because start-jarvis.ps1 reads them.
$engineName = 'lmstudio'
if ($UseCloud) { $engineName = 'cloud' }
[System.IO.File]::WriteAllText("$Cfg\jarvis-engine.txt", ($engineName + [Environment]::NewLine), $Utf8)
if ($UseCloud) {
  $cEng = [System.IO.File]::ReadAllText($cfgFile, [System.Text.Encoding]::UTF8)
  $cEng = $cEng -replace '(?m)^(\s*default\s*=\s*)"lmstudio"', '$1"cloud"'
  [System.IO.File]::WriteAllText($cfgFile, $cEng, $Utf8)
  if ($ApiModel) { [System.IO.File]::WriteAllText("$Cfg\jarvis-model.txt", ($ApiModel + [Environment]::NewLine), $Utf8) }
  $apiKey = $null
  if ($FromWizard) { $apiKey = $env:JARVIS_AI_API_KEY; $env:JARVIS_AI_API_KEY = $null }   # the wizard passes the key through its own process environment, never on a command line
  else {
    $sec = Read-Host "Paste the API key of your AI provider (typed hidden)" -AsSecureString
    $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  }
  $keyVar = switch ($ApiProvider) {
    'anthropic' { 'ANTHROPIC_API_KEY' }
    'openai'    { 'OPENAI_API_KEY' }
    'google'    { 'GEMINI_API_KEY' }
    default     { 'OPENAI_API_KEY' }
  }
  if ($apiKey) {
    [Environment]::SetEnvironmentVariable($keyVar, $apiKey, 'User')
    Set-Item -Path "Env:$keyVar" -Value $apiKey
    Write-Host "  The AI runs at $ApiProvider, model $ApiModel. Key saved as the user environment variable $keyVar (never in a file)." -ForegroundColor Green
  } else {
    Write-Host "  No API key was given: Jarvis cannot answer until you set $keyVar yourself." -ForegroundColor Yellow
    Write-JarvisLog 'provider engine chosen but no API key arrived'
  }
  if (($ApiProvider -eq 'other') -and $ApiBaseUrl) {
    [Environment]::SetEnvironmentVariable('OPENAI_BASE_URL', $ApiBaseUrl, 'User')
    $env:OPENAI_BASE_URL = $ApiBaseUrl
    Write-Host "  API address: $ApiBaseUrl" -ForegroundColor Green
  }
}
& (Join-Path $Repo 'tools\set-home-city.ps1') -City $City -NoAsk:$FromWizard   # ATMOSPHERICS weather; a city that is not found never stops the install

# ---------- 3. Python and web packages ----------
Write-InstallStep 3 "Installing Python and web packages (a few minutes)"
# a release tag like v1.0-installer breaks the version lookup (hatch-vcs); a fixed build version avoids that for every clone
$env:SETUPTOOLS_SCM_PRETEND_VERSION = "1.0.0"
$env:UV_LINK_MODE = 'copy'   # 2026-12-17: the install folder and the uv cache can be on different drives; copy without the "Failed to hardlink" warning
# uv keeps its own Python copies in %APPDATA%\uv\python and makes SHORT ALIAS FOLDERS
# (cpython-3.13-windows-x86_64-none) that are directory links to the real versioned folder.
# On some Windows 11 PCs those links cannot be walked and EVERY uv command dies with
# "The path cannot be traversed because it contains an untrusted mount point. (os error 448)"
# (seen on Phantom, 2026-12-02: the whole install stopped at this step).
# Deleting an alias link removes only the link, never the real Python folder; uv makes it again.
function Invoke-Uv([string[]]$UvArgs) {
  $log = Join-Path $env:TEMP 'jarvis-uv-step3.log'
  & uv @UvArgs 2>&1 | Tee-Object -FilePath $log
  $code = $LASTEXITCODE
  $text = ''
  if (Test-Path $log) { $text = [System.IO.File]::ReadAllText($log) }
  return @{ Code = $code; Text = $text }
}
function Remove-BrokenUvPythonLinks {
  $root = Join-Path $env:APPDATA 'uv\python'
  if (-not (Test-Path $root)) { return }
  foreach ($d in @(Get-ChildItem $root -Directory -Force -ErrorAction SilentlyContinue)) {
    if (-not ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
    $walks = $false
    try { $walks = Test-Path (Join-Path $d.FullName 'python.exe') } catch { $walks = $false }
    if ($walks) { continue }
    try {
      cmd /c rmdir "$($d.FullName)" 2>&1 | Out-Null
      Write-Host "  removed unreadable Python link: $($d.Name)" -ForegroundColor Yellow
      Write-JarvisLog "removed unreadable uv python link $($d.FullName)"
    } catch { Write-JarvisLog "could not remove uv python link $($d.FullName): $($_.Exception.Message)" }
  }
}
function Get-WorkingUvPython {
  # newest REAL (not a link) uv Python folder whose python.exe answers --version
  $root = Join-Path $env:APPDATA 'uv\python'
  if (-not (Test-Path $root)) { return '' }
  $cands = @(Get-ChildItem $root -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)) -and ($_.Name -match '^cpython-3\.\d+\.\d+-') } |
    Sort-Object Name -Descending)
  foreach ($c in $cands) {
    $exe = Join-Path $c.FullName 'python.exe'
    if (-not (Test-Path $exe)) { continue }
    & $exe --version 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { return $exe }
  }
  return ''
}
$SyncArgs = @('sync', '--extra', 'server', '--extra', 'speech', '--extra', 'scheduler', '--extra', 'gpu-metrics', '--extra', 'voice')
# 2026-12-17: a rerun keeps what is already installed. A plain 'uv sync' removed every hand-added package (Chatterbox, the NVIDIA
# libraries, the CUDA build of torch) and the voice step then downloaded several GB again. --inexact keeps extra packages;
# a CUDA build of torch (version ends in +cu...) is left alone, else the lockfile's processor-only torch would replace it.
$venvPy = Join-Path $Repo '.venv\Scripts\python.exe'
if (Test-Path $venvPy) {
  $SyncArgs += '--inexact'
  $torchVer = ''
  try { $torchVer = ("$(& $venvPy -c "import importlib.metadata as m; print(m.version('torch'))" 2>$null)").Trim() } catch { $torchVer = '' }
  if ($torchVer -match '\+cu') {
    $SyncArgs += @('--no-install-package', 'torch', '--no-install-package', 'torchaudio')
    Write-Host "  Keeping the installed graphics card build of torch ($torchVer)." -ForegroundColor Green
  }
  # Chatterbox pins transformers/tokenizers; with it installed they stay as they are (the server runs with them too)
  $cbVer = ''
  try { $cbVer = ("$(& $venvPy -c "import importlib.metadata as m; print(m.version('chatterbox-tts'))" 2>$null)").Trim() } catch { $cbVer = '' }
  if ($cbVer) { $SyncArgs += @('--no-install-package', 'transformers', '--no-install-package', 'tokenizers') }
}
$r = Invoke-Uv $SyncArgs
if ($r.Code -ne 0 -and $r.Text -match 'untrusted mount point|os error 448') {
  Write-Host "uv's Python links were unreadable (Windows error 448, a known Windows quirk, nothing is lost). Repairing them, then trying again..." -ForegroundColor Cyan
  Write-JarvisLog 'uv sync hit os error 448 (untrusted mount point): repairing uv python links'
  Remove-BrokenUvPythonLinks
  $r = Invoke-Uv $SyncArgs
  if ($r.Code -ne 0) {
    $py = Get-WorkingUvPython
    if ($py -ne '') {
      Write-Host "Trying again with the Python copy that works: $py" -ForegroundColor Yellow
      $r = Invoke-Uv ($SyncArgs + @('--python', $py))
    }
  }
  if ($r.Code -ne 0) {
    Write-Host "Last try: letting uv download a fresh Python copy..." -ForegroundColor Yellow
    & uv python install 3.12 2>&1 | Out-Host
    $r = Invoke-Uv ($SyncArgs + @('--python', '3.12'))
  }
  if ($r.Code -eq 0) { Write-Host "Repair worked." -ForegroundColor Green }
}
if ($r.Code -ne 0) {
  # The packages are missing, so Tado login, the wake word and the HUD cannot be set up.
  # Make the desktop shortcuts anyway and say exactly how to finish, instead of leaving nothing behind.
  try { New-JarvisShortcuts; Write-Host "The desktop shortcuts were made anyway." -ForegroundColor Yellow }
  catch { Write-JarvisLog "shortcuts after the uv failure: $($_.Exception.Message)" }
  Exit-Install "uv sync failed: the Python packages could not be installed. Open a NORMAL PowerShell, run these two commands:  uv cache clean  and  uv python install 3.12  - then run $Repo\install-jarvis.ps1 again."
}
# 'uv sync' removes hand-added packages, so these are added afterwards. Always start things with 'uv run --no-sync'.
uv pip install maxminddb maturin pdfplumber psutil huggingface_hub
if ($LASTEXITCODE -ne 0) { Exit-Install 'uv pip install failed: the helper packages (maxminddb, psutil ...) are missing.' }
# Tado support is optional and its package changes often (2026-11-07: 1.0.x disappeared from PyPI and stopped the whole install): never fatal.
uv pip install "python-tado>=1.0,<1.1"
if ($LASTEXITCODE -ne 0) { uv pip install "python-tado>=0.18,<1.0" }
if ($LASTEXITCODE -ne 0) {
  Write-Host "The Tado package (python-tado) could not be installed. Everything else works; Tado heating stays off until you run this script again." -ForegroundColor Yellow
  Write-JarvisLog "python-tado could not be installed (uv pip install failed)"
}
# optional speed-up module (Rust). Needs the Visual Studio C++ Build Tools AND the Windows SDK; without them it is skipped quietly (Jarvis works the same).
# Not built on ARM PCs either (Windows blocks the build there).
function Test-RustBuildReady {
  $sdk = (Test-Path "${env:ProgramFiles(x86)}\Windows Kits\10\Include") -and (Test-Path "${env:ProgramFiles(x86)}\Windows Kits\10\Lib")
  $vsw = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vc = $false
  if (Test-Path $vsw) { $vc = [bool](& $vsw -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null) }
  return ($sdk -and $vc)
}
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { Write-Host "ARM PC: the optional Rust speed-up module is skipped." }
elseif (-not (Test-RustBuildReady)) { Write-Host "Optional Rust speed-up module skipped (needs the Visual Studio C++ Build Tools and the Windows SDK). Jarvis works the same without it." -ForegroundColor Gray; Write-JarvisLog "rust module skipped: C++ build tools or Windows SDK missing" }
else {
  # 'minimal' profile: no doc component, so a repeated install can no longer collide on share\doc (fresh-PC bug report 2026-11-17)
  $haveStable = ((rustup toolchain list 2>$null) -join ' ') -match 'stable'
  if (-not $haveStable) {
    rustup toolchain install stable --profile minimal 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { rustup toolchain uninstall stable 2>&1 | Out-Null; rustup toolchain install stable --profile minimal 2>&1 | Out-Null }   # one clean retry after a half-written download
  }
  rustup default stable 2>&1 | Out-Null
  $rustLog = Join-Path $Cfg 'rust-build.log'
  uv run --no-sync maturin develop -m rust/crates/openjarvis-python/Cargo.toml --release 2>&1 | Out-File -FilePath $rustLog -Encoding ascii
  if ($LASTEXITCODE -ne 0) { Write-Host "Optional Rust speed-up module not built (details: $rustLog). Jarvis works the same without it." -ForegroundColor Gray; Write-JarvisLog "rust module build failed, see $rustLog" }
}
# npm that ships with the winget Node can be too old for frontend/package.json (needs npm >= 11.19.0): update it first (fresh-PC bug report 2026-11-17)
function Get-NpmVersion { try { return [version](("$(npm --version 2>$null)" -split "`n")[0].Trim() -replace '[^0-9.]','') } catch { return $null } }
$npmVer = Get-NpmVersion
if (-not $npmVer -or $npmVer -lt [version]'11.19.0') {
  Write-Host "npm $npmVer is too old for the HUD web packages: updating npm..." -ForegroundColor Yellow
  npm install -g npm@latest
  $npmVer = Get-NpmVersion
  if (-not $npmVer -or $npmVer -lt [version]'11.19.0') { npm install -g npm@11; $npmVer = Get-NpmVersion }   # npm 12 needs a newer Node
  Write-JarvisLog "npm version after update: $npmVer"
}
Set-Location "$Repo\frontend"; npm install --no-audit --no-fund; $npmCode = $LASTEXITCODE; Set-Location $Repo
if ($npmCode -ne 0) { Exit-Install "npm install failed (code $npmCode): the HUD web packages are missing." }
New-JarvisShortcuts   # as early as possible: Jarvis can be started now, even while the language model still downloads

# ---------- 4. offline location database for the world map (public download, size-checked) ----------
Write-InstallStep 4 "Downloading the offline location database"
if (-not (Test-Path "$Repo\tools\dbip.mmdb")) {
  $gzFile = "$Repo\tools\dbip.mmdb.gz"
  $downloaded = $false
  foreach ($m in 0, 1, 2) {
    $ym = (Get-Date).AddMonths(-$m).ToString("yyyy-MM")
    try { Invoke-WebRequest "https://download.db-ip.com/free/dbip-city-lite-$ym.mmdb.gz" -OutFile $gzFile -UseBasicParsing; $downloaded = $true; Write-Host "downloaded $ym"; break }
    catch { Write-Host "not available: $ym" }
  }
  if ($downloaded) {
    $in  = [IO.File]::OpenRead($gzFile)
    $gz  = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
    $out = [IO.File]::Create("$Repo\tools\dbip.mmdb")
    $gz.CopyTo($out); $out.Close(); $gz.Close(); $in.Close()
    Remove-Item $gzFile
    if ((Get-Item "$Repo\tools\dbip.mmdb").Length -lt 1MB) { Write-Host "Location database looks too small, deleting it." -ForegroundColor Yellow; Remove-Item "$Repo\tools\dbip.mmdb" }
  } else { Write-Host "Location database not downloaded. The world map works without it; run this script again later." -ForegroundColor Yellow }
}

# ---------- 5. wake word (optional) ----------
Write-InstallStep 5 "Wake word (optional)"
$NpuDir = "$Repo\tools\npu"
$wakeDone = "$NpuDir\.venv\jarvis-wake-ready.txt"   # written only when packages AND model files are complete, so a failed attempt is retried
if ($useWake -and -not (Test-WakeWordReady $NpuDir)) {
  $ProgressPreference = 'SilentlyContinue'
  Set-Location $NpuDir
  $vp = "$NpuDir\.venv\Scripts\python.exe"
  if (-not (Test-Path $vp)) { uv venv --python 3.12 .venv }
  uv pip install --python $vp sounddevice openwakeword==0.6.0
  $wakeOk = ($LASTEXITCODE -eq 0)
  if (-not $wakeOk) { Write-Host "Wake word packages FAILED to install. Wake word will not work (it is optional); run this script again to retry." -ForegroundColor Red }
  $md = "$NpuDir\.venv\Lib\site-packages\openwakeword\resources\models"
  New-Item -ItemType Directory -Force $md | Out-Null
  $base = "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/"
  # each file must match its known SHA256 hash, otherwise it is deleted
  $hashes = @{
    "embedding_model.onnx" = "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f"
    "melspectrogram.onnx"  = "ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f"
    "hey_jarvis_v0.1.onnx" = "94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb"
  }
  foreach ($f in $hashes.Keys) {
    try {
      Invoke-WebRequest ($base + $f) -OutFile "$md\$f" -UseBasicParsing
      if ((Get-FileHash "$md\$f" -Algorithm SHA256).Hash.ToLower() -ne $hashes[$f]) { Remove-Item "$md\$f"; $wakeOk = $false; Write-Host "HASH MISMATCH for $f - file deleted" -ForegroundColor Red }
      else { Write-Host "downloaded and verified $f" }
    } catch { $wakeOk = $false; Write-Host "FAILED to download $f ($($_.Exception.Message))" -ForegroundColor Red }
  }
  if ($wakeOk) { [System.IO.File]::WriteAllText($wakeDone, 'wake word packages and models complete', $Utf8) }
  Set-Location $Repo
}

# ---------- 6. language model (LM Studio; skipped when the AI runs at a provider) ----------
Write-InstallStep 6 "Language model (LM Studio, a download can take a while)"
$lmsCmd = Get-LmsCommand
$chosen = $null
if ($UseCloud) {
  $chosen = $ApiModel
  Write-Host "  Skipped: the AI runs at $ApiProvider over the internet, model $ApiModel." -ForegroundColor Cyan
}
if (-not $UseCloud) {
if (-not $lmsCmd -and $FromWizard) {
  # a fresh LM Studio creates its command line tool only after it has been started once
  $lmsApp = Get-LmStudioApp
  if ($lmsApp) {
    Write-Host "  Starting LM Studio once so it creates its command line tool (waiting up to 90 s)..." -ForegroundColor Cyan
    Start-Process $lmsApp
    $lmsFile = "$env:USERPROFILE\.lmstudio\bin\lms.exe"
    for ($w = 0; $w -lt 45 -and -not (Test-Path $lmsFile); $w++) { Start-Sleep -Seconds 2 }
    if (Test-Path $lmsFile) {
      $lmsCmd = $lmsFile
      & $lmsFile bootstrap 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-JarvisLog "lms bootstrap ended with code $LASTEXITCODE" }
    }
    Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Stop-Process -Force   # was started only to create lms.exe; start-jarvis.ps1 opens the real window later
  }
}
$chosen = $null
if (-not $lmsCmd) {
  Write-Host "  LM Studio command 'lms' not found. Open LM Studio once, run: lms bootstrap, open a NEW PowerShell and run this script again." -ForegroundColor Yellow
} else {
  if ((Get-HardwareInfo).Arm) { Enable-ArmLmStudioEngine $lmsCmd }
  $online = ''
  if ($OnlineModel -match '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$') { $online = $OnlineModel }
  elseif (-not $FromWizard) { $online = Find-OnlineModel }
  $bgTier = 0
  if ($FromWizard) {
    # Wizard: a model that is already in LM Studio is loaded now. A download (the model found online, or one of the three sizes) runs in the BACKGROUND
    # (tools\model-download.ps1), so the setup continues, the desktop icons exist and Jarvis can be started while it downloads.
    if (Test-ModelId $ModelId) { $chosen = $ModelId }
    if (-not $chosen -and $ModelTier -ge 1) { $bgTier = $ModelTier }
    if ($online -or $bgTier -ge 1) {
      $dlArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$Repo\tools\model-download.ps1`"", '-Lms', "`"$lmsCmd`"")
      if ($online) { $dlArgs += '-OnlineModel'; $dlArgs += $online }
      if ($bgTier -ge 1) { $dlArgs += '-ModelTier'; $dlArgs += "$bgTier" }
      if ($chosen) { $dlArgs += '-InterimId'; $dlArgs += $chosen }
      Remove-Item (Join-Path $Cfg 'model-download.txt') -ErrorAction SilentlyContinue
      Write-Host "  The language model downloads in the background. You can start Jarvis meanwhile; progress: LM Studio (Downloads) and $Cfg\model-download.txt" -ForegroundColor Cyan
      Write-WizardLine $StatusFile "STEP 6|Language model: the download continues in the background (watch it in LM Studio)"
      # started through WMI, so it is NOT a child of this script: the wizard ends this script's process tree when the setup is done
      $started = $false
      try {
        $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('powershell.exe ' + ($dlArgs -join ' ')) }
        $started = ($r.ReturnValue -eq 0)
      } catch { Write-JarvisLog "model download could not be started through WMI: $($_.Exception.Message)" }
      if (-not $started) { Start-Process powershell.exe -ArgumentList $dlArgs -WindowStyle Hidden }
      # show the LM Studio window so the person can watch the download (LM Studio is single-instance: a second start only brings its window to the front)
      $lmsAppShow = Get-LmStudioApp
      if ($lmsAppShow) {
        Start-Sleep -Seconds 3
        Start-Process explorer.exe -ArgumentList ('"{0}"' -f $lmsAppShow); Start-Sleep -Seconds 4
        if (-not @(Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count) { Start-Process explorer.exe -ArgumentList ('"{0}"' -f $lmsAppShow) }
      }
    }
  } else {
    # console: one model after the other, the window shows everything
    if ($online) { $chosen = Get-OnlineModel $lmsCmd $online }
    if (-not $chosen) {
      $installedModels = @(Get-LlmModel $lmsCmd)
      if ($installedModels.Count -gt 0) { $chosen = Select-InstalledModel $installedModels }
    }
    if (-not $chosen) { $chosen = Save-ModelTier $lmsCmd $ModelTier }
  }
  if ($chosen -and -not (Test-ModelId $chosen)) { Write-Host "  Model name has unexpected characters, not used: $chosen" -ForegroundColor Yellow; $chosen = $null }
  if ($chosen) {
    Write-Host "  Loading $chosen (context 8192)..." -ForegroundColor Cyan
    Write-WizardLine $StatusFile "STEP 6|Loading $chosen into memory (this can take a few minutes, please wait)"
    $parArg = @(); if (-not (Find-NvidiaSmi)) { $parArg = @('--parallel', '1') }   # processor only: one slot keeps the prompt cached
    # Only ONE language model in memory: a rerun of the setup does not load the chosen model a second time,
    # and another model loaded earlier (e.g. by the HUD model switch) is unloaded first.
    $loadedNow = @()
    try { $loadedNow = @((Invoke-RestMethod "http://localhost:$JarvisLmStudioPort/api/v0/models" -TimeoutSec 5).data | Where-Object { $_.state -eq 'loaded' -and ($_.type -eq 'llm' -or $_.type -eq 'vlm') } | ForEach-Object { [string]$_.id }) } catch { $loadedNow = @() }
    if (($loadedNow.Count -eq 1) -and ($loadedNow[0] -eq $chosen)) { Write-Host "  $chosen is already loaded, skipped." -ForegroundColor Green }
    else {
      if ($loadedNow.Count -gt 0) { Write-Host "  Unloading the other model(s): $($loadedNow -join ', ')" -ForegroundColor Cyan; & $lmsCmd unload --all 2>&1 | Out-Null }
      & $lmsCmd load $chosen -c 8192 -y @parArg
    }
    # remember the choice: start-jarvis.ps1 loads this model when none is loaded
    [System.IO.File]::WriteAllText((Join-Path $Cfg 'jarvis-model.txt'), $chosen, $Utf8)
    Write-Host "  Model saved: $chosen" -ForegroundColor Green
  }
}
}
$modelPending = ((-not $UseCloud) -and $FromWizard -and (Test-Path (Join-Path $Cfg 'model-download.txt')))

# ---------- 7. document search: LM Studio plugin Big RAG (optional; https://lmstudio.ai/mindstudio/big-rag) ----------
Write-InstallStep 7 "Document search (optional)"
if ($FromWizard) { $ragAsked = [bool]$WantRag }
else { $ragAsked = (([string](Read-Host "Set up document search over your own files? Indexing is slow and the feature is fussy (y/N)")).Trim() -match '^[yY]') }
if ($ragAsked -and -not $lmsCmd) {
  Write-Host "  LM Studio command 'lms' not found. Document search builds its index with the LM Studio plugin Big RAG, so LM Studio is needed for this part even when the AI runs at a provider (your questions are still answered by the provider). Run lms bootstrap, open a NEW PowerShell and run this script again." -ForegroundColor Yellow
} elseif ($ragAsked) {
  # embedding model: needed by the plugin and by the oracle_search tool (small download)
  # already in LM Studio (its key is text-embedding-nomic-embed-text-v1.5): no download, no error lines
  $embOk = (@(Get-LlmModel $lmsCmd '' | Where-Object { "$($_.modelKey)" -match 'nomic-embed' }).Count -gt 0)
  if ($embOk) { Write-Host "  Embedding model (nomic-embed-text) already in LM Studio, skipped." -ForegroundColor Green }
  else { Write-Host "  Downloading the embedding model (nomic-embed-text, small)..." -ForegroundColor Cyan }
  # 'nomic-ai/nomic-embed-text-v1.5' is not an LM Studio Hub name (error "artifact does not exist"): the GGUF repo is tried first.
  # The spinner lines of lms are dropped, only the result lines are shown.
  foreach ($eid in 'nomic-ai/nomic-embed-text-v1.5-GGUF', 'nomic-embed-text-v1.5') {
    if ($embOk) { break }
    & $lmsCmd get $eid --gguf -y 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match '\w' -and $_ -notmatch 'Resolving|Pending|\[\?25' } | Select-Object -Last 3 | ForEach-Object { Write-Host "    $_" }
    $embOk = (@(Get-LlmModel $lmsCmd '' | Where-Object { "$($_.modelKey)" -match 'nomic-embed' }).Count -gt 0)
  }
  if (-not $embOk) { Write-Host "  Embedding model not found after download. Get it later in LM Studio: search for nomic-embed-text-v1.5" -ForegroundColor Yellow }
  # plugin: first try the command line, then the lmstudio:// link
  $ragDir = Join-Path $env:USERPROFILE ".lmstudio\extensions\plugins\mindstudio\big-rag"
  if (-not (Test-Path $ragDir)) {
    Write-Host "  Installing plugin mindstudio/big-rag..." -ForegroundColor Cyan
    & $lmsCmd get mindstudio/big-rag -y
    if ($LASTEXITCODE -ne 0) { Write-JarvisLog "lms get mindstudio/big-rag ended with code $LASTEXITCODE" }
    Start-Sleep -Seconds 3
  }
  if (-not (Test-Path $ragDir)) {
    Write-Host "  Opening the plugin page in LM Studio..." -ForegroundColor Cyan
    Start-Process "lmstudio://plugin?owner=mindstudio&name=big-rag"
    if ($FromWizard) {
      Write-WizardLine $StatusFile "STEP 7|Document search: in LM Studio click install for Big RAG (waiting up to 2 minutes)"
      for ($w = 0; $w -lt 60 -and -not (Test-Path $ragDir); $w++) { Start-Sleep -Seconds 2 }
    } else { Read-Host "  In LM Studio click the install button for Big RAG, wait until it is done, THEN press Enter here" | Out-Null }
  }
  if (Test-Path $ragDir) { Write-Host "  Big RAG plugin found." -ForegroundColor Green }
  else { Write-Host "  Could not confirm the plugin folder (the path may differ). Check LM Studio > Plugins for Big RAG." -ForegroundColor Yellow }
  # folders for the plugin: documents + search index. From the wizard page (or asked here); defaults as before: JARVIS_DOC_ROOT or Documents\ORACLE, and C:\AI\Big-RAG
  $defDocs = $env:JARVIS_DOC_ROOT
  if (-not $defDocs) { $defDocs = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'ORACLE' }
  $defIndex = 'C:\AI\Big-RAG'
  $ragDocs = $RagDocsDir; $ragIndex = $RagIndexDir
  if (-not $FromWizard) {
    $a = ([string](Read-Host "  Folder with the documents to search (Enter = $defDocs)")).Trim(); if ($a) { $ragDocs = $a }
    $b = ([string](Read-Host "  Folder for the search index (Enter = $defIndex)")).Trim(); if ($b) { $ragIndex = $b }
  }
  if (-not $ragDocs) { $ragDocs = $defDocs }
  if (-not $ragIndex) { $ragIndex = $defIndex }
  # settings file of the plugin (~\.lmstudio\big-rag-tools-config.json): Jarvis and the plugin's tools read the folders from here.
  # A re-run with the untouched defaults keeps folders the user already set earlier.
  $ragCfgFile = Join-Path $env:USERPROFILE '.lmstudio\big-rag-tools-config.json'
  $ragCfg = [ordered]@{ embeddingModel = 'nomic-ai/nomic-embed-text-v1.5-GGUF'; retrievalLimit = 5; retrievalAffinityThreshold = 0.5 }
  $oldCfg = $null
  if (Test-Path $ragCfgFile) { try { $oldCfg = Get-Content $ragCfgFile -Raw | ConvertFrom-Json; foreach ($pr in $oldCfg.PSObject.Properties) { $ragCfg[$pr.Name] = $pr.Value } } catch { $oldCfg = $null } }
  if ($oldCfg -and $oldCfg.documentsDirectory -and ($ragDocs -eq $defDocs)) { $ragDocs = [string]$oldCfg.documentsDirectory }
  if ($oldCfg -and $oldCfg.vectorStoreDirectory -and ($ragIndex -eq $defIndex)) { $ragIndex = [string]$oldCfg.vectorStoreDirectory }
  foreach ($d in $ragDocs, $ragIndex) { try { if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null } } catch { Write-Host "  Could not create the folder $d ($($_.Exception.Message))" -ForegroundColor Yellow; Write-JarvisLog "rag folder not created: $d" } }
  $ragCfg['documentsDirectory'] = $ragDocs; $ragCfg['vectorStoreDirectory'] = $ragIndex
  try {
    New-Item -ItemType Directory -Force (Split-Path $ragCfgFile) | Out-Null
    [System.IO.File]::WriteAllText($ragCfgFile, (($ragCfg | ConvertTo-Json) + "`n"), $Utf8)
    Write-Host "  Big RAG folders saved: documents = $ragDocs ; index = $ragIndex" -ForegroundColor Green
  } catch { Write-Host "  Could not save the Big RAG folders ($($_.Exception.Message)). Set them in LM Studio (chat > Big RAG plugin)." -ForegroundColor Yellow; Write-JarvisLog "big-rag config not written: $($_.Exception.Message)" }
  Write-Host "  Put your documents in: $ragDocs" -ForegroundColor Green
}

# ---------- 8. voice: speech recognition (Whisper size) and voice (Kokoro or Chatterbox), each tested after the download ----------
Write-InstallStep 8 "Voice models (a few minutes, much longer for the GPU voice)"
$llmGB = -1   # size of the language model sharing the graphics card: used for the recommendation
if ($chosen) { foreach ($lm in @(Get-LlmModel $lmsCmd)) { if ($lm.modelKey -eq $chosen) { $llmGB = [math]::Round($lm.sizeBytes / 1GB, 1) } } }
if ($llmGB -lt 0 -and $modelPending) { $tierGB = ($JarvisModelTiers | Where-Object { $_.Tier -eq $ModelTier } | Select-Object -First 1).Gb; if ($tierGB) { $llmGB = $tierGB } }   # still downloading: the chosen size
$vs = @{ Repo = $Repo; Whisper = $WhisperModel; Tts = $TtsChoice; VoiceClip = $VoiceClip; LlmGB = $llmGB; StatusFile = $StatusFile; StatusStep = 8 }
if (-not $FromWizard) { $vs.Ask = $true }
& "$Repo\tools\voice-setup.ps1" @vs
# the voice needs the small English language model of spaCy; install it now (pinned official release) so the first spoken answer does not download it
uv pip install "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl" 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "  spaCy language model not installed (code $LASTEXITCODE). The first spoken answer downloads it." -ForegroundColor Yellow }

# ---------- 9. Hue and Tado (optional) ----------
Write-InstallStep 9 "Philips Hue and Tado (optional)"
if ($useHue -and -not $FromWizard) {
  Write-Host "Philips Hue (https://www.philips-hue.com/en-us/explore-hue)"
  Connect-HueBridge ([string](Read-Host "IP address of your Hue bridge (Hue app > Settings > Bridge)")).Trim()
}
if ($useSonos) {
  if (-not $FromWizard) { $SonosIp = ([string](Read-Host "IP address of your Sonos speaker (Sonos app > Settings > System > About My System)")).Trim() }
  Save-SonosIp $SonosIp
}
if ($useTado) {
  Write-Host "Tado login (https://www.tado.com/en): a link appears. Open it in your browser, SIGN IN to your Tado account first (the confirm button does nothing before that), then approve the login (within 5 minutes)."
  if (-not $FromWizard) { uv run --no-sync python tools\tado_login.py }
  elseif (Test-Path "$Cfg\tado-token.json") { Write-Host "Tado login already saved." }
  else {
    # The wizard shows two buttons while a "Tado:" step line is up; they drop these flag files.
    $tNew = "$StatusFile.tado-new"; $tSkip = "$StatusFile.tado-skip"
    Remove-Item $tNew, $tSkip -ErrorAction SilentlyContinue
    $tOut = Join-Path $env:TEMP 'tado-login-out.txt'; $tErr = Join-Path $env:TEMP 'tado-login-err.txt'
    do {
      $again = $false
      Remove-Item $tOut, $tErr -ErrorAction SilentlyContinue
      Write-WizardLine $StatusFile "STEP 9|Tado: sign in on the page that opens, then approve (buttons below: new code, or skip)"
      $env:JARVIS_TADO_NO_BROWSER = '1'   # this script opens the login page itself; without this tado_login.py opens a SECOND tab
      $tp = Start-Process -FilePath uv -ArgumentList 'run','--no-sync','python','-u','tools\tado_login.py' -WorkingDirectory $Repo -RedirectStandardOutput $tOut -RedirectStandardError $tErr -NoNewWindow -PassThru
      Remove-Item Env:\JARVIS_TADO_NO_BROWSER -ErrorAction SilentlyContinue
      $opened = $false; $waited = 0
      while (-not $tp.HasExited) {
        Start-Sleep -Seconds 2
        $waited += 2
        if (Test-Path $tNew) { Remove-Item $tNew -ErrorAction SilentlyContinue; $again = $true; break }
        if (Test-Path $tSkip) { Remove-Item $tSkip -ErrorAction SilentlyContinue; break }
        if ($waited -eq 300) { Write-WizardLine $StatusFile "STEP 9|Tado: the code expired. Click new code, or skip (skips by itself in 2 minutes)" }
        if ($waited -ge 420) { break }
        if ($opened) { continue }
        $all = ''; foreach ($f in $tOut, $tErr) { if (Test-Path $f) { $all += (Get-Content $f -Raw -ErrorAction SilentlyContinue) + "`n" } }
        $m = [regex]::Match($all, 'https://[^\s"''<>]*user_code[^\s"''<>]*')
        if (-not $m.Success) { $m = [regex]::Match($all, 'https://[^\s"''<>]*tado[^\s"''<>]*') }
        if ($m.Success) {
          $tu = $m.Value.TrimEnd('.', ',', ')'); Write-Host "  Tado login page: $tu"
          try { Start-Process $tu } catch { Start-Process cmd.exe -ArgumentList '/c','start','',$tu -WindowStyle Hidden }
          $opened = $true
        }
      }
      if (-not $tp.HasExited) { taskkill.exe /PID $tp.Id /T /F | Out-Null }
      foreach ($f in $tOut, $tErr) { if (Test-Path $f) { Write-Host "  [tado output] $((Get-Content $f -Raw) -replace '\s+',' ')" } }   # kept in the install log for troubleshooting
    } while ($again)
    if (Test-Path "$Cfg\tado-token.json") { Write-Host "Tado login saved." }
    else { Write-Host "Tado is not logged in yet. Set it up later in the HUD: settings (gear) > SMART HOME > TADO LOGIN." -ForegroundColor Yellow }
    Write-WizardLine $StatusFile "STEP 9|Smart home setup finished"
  }
}

# ---------- 10. fan monitor (optional, needs administrator rights once), web search key, desktop shortcuts ----------
Write-InstallStep 10 "Fan monitor (Windows asks for administrator permission once)"
if (Get-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue) {
  Write-Host "  Fan monitor task already exists, skipped." -ForegroundColor Green
} elseif ($FromWizard -or (Get-Consent "Install the fan monitor for the HUD's fan panel (LibreHardwareMonitor, https://github.com/LibreHardwareMonitor/LibreHardwareMonitor; Windows asks for administrator permission)?")) {
  $fanRes = Join-Path $env:TEMP 'jarvis-fan-result.txt'
  Remove-Item $fanRes -ErrorAction SilentlyContinue
  try {
    Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -ResultFile "{1}"' -f (Join-Path $Repo 'tools\install-fan-monitor.ps1'), $fanRes)
    $fr = if (Test-Path $fanRes) { (Get-Content $fanRes -Raw).Trim() } else { 'FAIL|no answer' }
  } catch { $fr = 'FAIL|administrator permission was not given' }
  if ($fr -eq 'OK') { Write-Host "  Fan monitor installed and answering on port 8085." -ForegroundColor Green }
  elseif ($fr -eq 'NOWEB') { Write-Host "  Fan monitor installed, but its web server did not answer. Open LibreHardwareMonitor once (as administrator), Options > Remote Web Server > Run, turn Run On Windows Startup off." -ForegroundColor Yellow }
  else { Write-Host "  Fan monitor not installed ($($fr -replace '^FAIL\|', '')). The HUD works without it; see README, live fan speeds." -ForegroundColor Yellow }
} else { Write-Host "  Skipped. The HUD works without it." }

Write-InstallStep 10 "Web search and your other devices"
# The wizard page offers Firecrawl, Tavily, DuckDuckGo (no key) or another provider (youcom, serply).
# The names and the key variables are the ones src\openjarvis\tools\web_search.py reads.
$wsEngine = ([string]$WebSearchEngine).Trim().ToLower()
$key = $null
if ($FromWizard) { $key = $env:JARVIS_WEBSEARCH_KEY; $env:JARVIS_WEBSEARCH_KEY = $null }   # passed through the wizard's own process environment, never on a command line
else {
  if (-not $wsEngine) { $wsEngine = ([string](Read-Host "Web search provider: firecrawl, tavily, duckduckgo, youcom, serply (Enter to skip)")).Trim().ToLower() }
  if ($wsEngine -and ($wsEngine -ne 'duckduckgo')) {
    $sec = Read-Host "Paste the API key for $wsEngine (typed hidden, Enter to skip)" -AsSecureString
    $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  }
}
$wsKnown = @('firecrawl', 'tavily', 'duckduckgo', 'youcom', 'serply')
if ($wsEngine -and ($wsKnown -notcontains $wsEngine)) {
  Write-Host "  Web search provider '$wsEngine' is not one Jarvis knows ($($wsKnown -join ', ')). Web search stays off." -ForegroundColor Yellow
  Write-JarvisLog "unknown web search engine '$wsEngine' came from the wizard"
  $wsEngine = ''
}
$wsKeyVar = switch ($wsEngine) {
  'firecrawl' { 'FIRECRAWL_API_KEY' }
  'tavily'    { 'TAVILY_API_KEY' }
  'youcom'    { 'YOUDOTCOM_API_KEY' }
  'serply'    { 'SERPLY_API_KEY' }
  default     { '' }
}
if ($wsEngine) {
  [Environment]::SetEnvironmentVariable('OPENJARVIS_WEB_SEARCH_ENGINE', $wsEngine, 'User')
  $env:OPENJARVIS_WEB_SEARCH_ENGINE = $wsEngine
  if ($key -and $wsKeyVar) {
    [Environment]::SetEnvironmentVariable($wsKeyVar, $key, 'User')
    Set-Item -Path "Env:$wsKeyVar" -Value $key
    Write-Host "  Web search: $wsEngine. Key saved as the user environment variable $wsKeyVar (never in a file)." -ForegroundColor Green
  } elseif ($wsEngine -eq 'duckduckgo') {
    Write-Host "  Web search: DuckDuckGo (no key needed)." -ForegroundColor Green
  } else {
    Write-Host "  Web search: $wsEngine, but no key arrived. A key from an earlier install is kept; otherwise web search stays off." -ForegroundColor Yellow
  }
} else { Write-Host "  Web search: off." }

# ---------- the devices of the smart home pages that have no step of their own ----------
if ($WantOxxify -and $OxxifyIp) {
  [System.IO.File]::WriteAllText("$Cfg\oxxify-ip.txt", ($OxxifyIp + [Environment]::NewLine), $Utf8)
  Write-Host "  Oxxify address saved: $OxxifyIp" -ForegroundColor Green
  Write-Host "  One step left for Oxxify: in the Jarvis folder run   uv run --no-sync python tools\oxxify.py setup   (it asks for the unit password and writes oxxify.json)." -ForegroundColor Yellow
  Write-JarvisLog 'oxxify address saved; tools\oxxify.py setup still has to be run by hand'
}
if ($WantOpenDevice -and $OpenName) {
  $devFile = "$Cfg\other-devices.json"
  $devs = @()
  if (Test-Path $devFile) { try { $devs = @(Get-Content $devFile -Raw | ConvertFrom-Json) } catch { $devs = @(); Write-JarvisLog 'other-devices.json could not be read, started a new one' } }
  $devs = @($devs | Where-Object { $_.name -ne $OpenName })
  $devs += [pscustomobject]@{ name = $OpenName; address = $OpenAddr; does = $OpenWhat }
  [System.IO.File]::WriteAllText($devFile, ((ConvertTo-Json @($devs) -Depth 4) + [Environment]::NewLine), $Utf8)
  Write-Host "  Other device saved: $OpenName ($OpenAddr) - $OpenWhat" -ForegroundColor Green
  Write-Host "  Jarvis knows its name and address now. Do the pairing in its own app (Matter, Home Assistant or your MQTT broker)." -ForegroundColor Yellow
}
# ---------- optional live voice (Qwen3-TTS streaming + faster-whisper + echo cancel; NVIDIA only) ----------
$liveDir = Join-Path $Repo 'tools\voice-engine'
$livePy = Join-Path $liveDir '.venv\Scripts\python.exe'
$useLive = $false
if (Test-Path (Join-Path $liveDir 'install.ps1')) {
  if ($FromWizard) { $useLive = [bool]$WantLiveVoice -or $TtsChoice -eq 'live' }
  # 2026-12-20: 'Qwen live voice only' picked in step 8 (server voice = none): install it without asking, no other voice
  elseif ((Find-NvidiaSmi) -and ("$(Get-Content (Join-Path $Cfg 'config.toml') -Raw -ErrorAction SilentlyContinue)" -match '(?m)^[ \t]*tts_backend[ \t]*=[ \t]*"none"')) { $useLive = $true; $TtsChoice = 'live' }
  # 2026-12-20: no second question: Kokoro or Chatterbox chosen in step 8 = that voice only, never Qwen on top
}
if ($useLive -and -not $FromWizard -and -not $WantMood -and (Find-NvidiaSmi)) { $WantMood = Read-YesNo "  Let Jarvis read your mood from your voice and answer in a fitting tone? (2 GB download at the first start, about 0.9 GB graphics memory)" }
if ($useLive -and (Test-Path $livePy)) {
  Write-Host "  Live voice already installed, skipped." -ForegroundColor Green
  # an engine installed before v1.64 has no funasr yet, the package the mood reading needs
  & $livePy -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('funasr') else 1)"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "  Adding the mood package (funasr) to the live voice..."
    uv pip install --python $livePy funasr
    if ($LASTEXITCODE -ne 0) { Write-JarvisLog "funasr did not install (code $LASTEXITCODE): no mood reading"; Write-Host "  The mood package did not install: Jarvis works without mood reading." -ForegroundColor Yellow }
  }
}
elseif ($useLive -and -not (Find-NvidiaSmi)) {
  Write-Host "  Live voice skipped: it needs an NVIDIA graphics card." -ForegroundColor Yellow
  Write-JarvisLog 'live voice chosen but no NVIDIA graphics card found'
} elseif ($useLive) {
  Write-InstallStep 10 "Live voice: installing (about 16 GB, this can take a long time, please wait)"
  try {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $liveDir 'install.ps1')
    $liveRc = $LASTEXITCODE
  } catch { $liveRc = 1; Write-JarvisLog "live voice install threw: $($_.Exception.Message)" }
  if ($liveRc -eq 0 -and (Test-Path $livePy)) { Write-Host "  Live voice installed. In the HUD settings: VOICE > ENGINE > QWEN LIVE (its voice models download on first start)." -ForegroundColor Green }
  else {
    Write-Host "  Live voice did not install completely (code $liveRc). Jarvis works without it; to retry run: powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1" -ForegroundColor Yellow
    Write-JarvisLog "live voice install failed with code $liveRc"
    # 2026-12-17: no Kokoro stand-in when the live voice was the choice (one voice only): Jarvis stays without a voice until the retry works
    if ($TtsChoice -eq 'live') { Write-Host "  Jarvis has no voice until the live voice is installed: run the line above (its log: %USERPROFILE%\.openjarvis\logs\live-voice-install.log)." -ForegroundColor Yellow }
  }
}
# the HUD speaks with the voice chosen in the wizard: QWEN LIVE only when the live voice was ticked, else the voice of step 8
# (the HUD's own default is QWEN LIVE whenever the engine answers, which also loaded the Qwen voice next to the chosen one)
if (($FromWizard -or $WantMood) -and (Test-Path $livePy)) {
  try {
    $hsFile = Join-Path $Cfg 'hud-settings.json'; $hsObj = [ordered]@{}
    if (Test-Path $hsFile) { $j = [System.IO.File]::ReadAllText($hsFile, [System.Text.Encoding]::UTF8) | ConvertFrom-Json; foreach ($p in $j.PSObject.Properties) { $hsObj[$p.Name] = $p.Value } }
    if ($FromWizard) { $hsObj['qv'] = [bool]$useLive }
    if ($useLive -and $WantMood) { $hsObj['qm'] = $true }   # not ticked: an earlier choice in the HUD stays
    [System.IO.File]::WriteAllText($hsFile, ($hsObj | ConvertTo-Json -Compress), $Utf8)
    if ($useLive -and $WantMood) { Write-Host "  Mood reading: on (HUD settings > MOOD)." -ForegroundColor Green }
    if ($useLive) { Write-Host "  HUD voice engine: QWEN LIVE (switch in the HUD settings, VOICE > ENGINE)." -ForegroundColor Green }
    else { Write-Host "  HUD voice engine: CHATTERBOX / KOKORO as chosen (one voice only)." -ForegroundColor Green }
  } catch { Write-JarvisLog "hud-settings.json not updated: $($_.Exception.Message)" }
}
# ---------- final checks ----------
Write-Host ""; Write-Host "Checks:" -ForegroundColor Cyan
Write-CheckResult -Name "lms (LM Studio command)" -Ok ([bool](Get-LmsCommand)) -Hint "open LM Studio once, then run: lms bootstrap"
Write-CheckResult -Name "nvidia-smi" -Ok ([bool](Find-NvidiaSmi)) -Hint "no NVIDIA GPU: the GPU gauges will not work, the rest does"
Write-CheckResult -Name "settings file" -Ok (Test-Path $cfgFile) -Hint "rerun this script"
Write-CheckResult -Name "wake word" -Ok (Test-WakeWordReady $NpuDir) -Hint "optional"
Write-CheckResult -Name "live voice" -Ok (Test-Path $livePy) -Hint "optional, NVIDIA only: tools\voice-engine\install.ps1"
Write-CheckResult -Name "language model" -Ok ([bool]$chosen -or $modelPending) -Hint "choose one in step 6 (run this script again) or load one in LM Studio"
if ($modelPending -and -not $chosen) { Write-Host "  (the language model is still downloading in the background: see LM Studio)" -ForegroundColor Cyan }
Write-Host ""
Write-Host "Still to do by hand:" -ForegroundColor Yellow
Write-Host " 1. Open LM Studio once, then in PowerShell run: lms bootstrap  (open a NEW PowerShell afterwards)"
Write-Host " 2. Language model: chosen in step 6 above. Skipped it, or want another? Run this script again."
Write-Host " 3. Double-click the Jarvis icon on your desktop. In your browser allow the microphone and remember the decision."
if ($ragAsked) {
  Write-Host " 4. Document search (Big RAG): the documents and index folders are already saved (step 7). In LM Studio open a chat and enable the Big RAG plugin;"
  Write-Host "    if its settings show empty folders, copy them from the lines in step 7. Send one message to start indexing (slow)."
  Write-Host "    Then in the Jarvis folder run: uv run --no-sync python tools\ragcache.py   (see README, Document search)"
} else {
  Write-Host " 4. Optional document search: run this script again and answer y in step 7 (README, Document search)."
}
if (Test-Path $JarvisLogFile) { Write-Host "Notes about skipped or failed optional parts: $JarvisLogFile" }
Write-Host "Done." -ForegroundColor Green
Write-WizardLine $StatusFile 'DONE|finished'
if ($FromWizard) { try { Stop-Transcript | Out-Null } catch { Write-JarvisLog "install log not stopped: $($_.Exception.Message)" } }
exit 0
