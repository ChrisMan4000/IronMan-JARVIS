# IronMan J.A.R.V.I.S. installer for Windows 11 (Windows PowerShell 5, normal non-admin window).
# Run it from inside the cloned folder:
#   powershell -ExecutionPolicy Bypass -File .\install-jarvis.ps1
# It asks before every optional part (Hue, Tado, wake word, document search, fan monitor, web search key). Run it again any time; finished parts are skipped.
# A part or value given as a parameter is used without asking for it.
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
  [ValidateRange(0, 3)][int]$ModelTier = 0,              # 1-3 = download that size ($JarvisModelTiers in tools\jarvis-common.ps1), 0 = none
  [string]$ModelId = '',        # an LM Studio model that is already installed
  [string]$OnlineModel = '',    # optional: Hugging Face repo found by tools\model-search.ps1 (tested after the download; on failure the choice above is used)
  [ValidateSet('', 'tiny', 'base', 'small', 'medium', 'large-v3')][string]$WhisperModel = '',   # speech recognition size (empty = recommended for this PC, see tools\voice-setup.ps1)
  [ValidateSet('', 'kokoro', 'chatterbox', 'chatterbox-v2', 'chatterbox-turbo', 'live')][string]$TtsChoice = '',   # chatterbox = Multilingual V3, chatterbox-turbo = English only, live = Qwen live voice only (empty = kokoro; plain PowerShell use asks)
  [string]$VoiceClip = '',      # optional clip of your OWN voice for Chatterbox
  [string]$City = '',           # home city for the HUD weather (tools\set-home-city.ps1); empty = keep / ask in plain PowerShell
  [ValidateSet('', 'anthropic', 'openai', 'google', 'other')][string]$ApiProvider = '',   # the AI runs at that provider instead of LM Studio
  [string]$ApiModel = '',       # the model name at that provider, for example claude-sonnet-4.5
  [string]$ApiBaseUrl = '',     # only for ApiProvider 'other': the web address of its OpenAI-compatible API
  [string]$WebSearchEngine = '', # firecrawl|tavily|duckduckgo|youcom|serply (empty = no web search)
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
. (Join-Path $Repo 'tools\jarvis-models.ps1')
. (Join-Path $Repo 'tools\jarvis-settings.ps1')
$liveDir = Join-Path $Repo 'tools\voice-engine'
$liveInstaller = Join-Path $liveDir 'install.ps1'
$livePy = Join-Path $liveDir '.venv\Scripts\python.exe'
$oxxifyFile = Join-Path $JarvisConfigDir 'oxxify-ip.txt'
$StepCount = 10   # the wizard's progress bar has 10 steps; the console shows the same numbers
$UseCloud = ($ApiProvider -ne '')   # wizard page "Where the AI runs": the AI answers at an AI provider over the internet

# ---------- helpers ----------
function Confirm-PartWanted([switch]$Wanted, [string]$Question, [switch]$NoAsk) {
  # an optional part: yes when its -Want switch was given; else the console asks and the wizard (-NoAsk) means no
  if ($Wanted) { return $true }
  if ($NoAsk) { return $false }
  return (Read-YesNo $Question)
}
function Read-Secret([string]$Question) {
  # typed hidden; '' when only Enter was pressed
  $secure = Read-Host $Question -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
function Receive-WizardSecret([string]$Name) {
  # A key the wizard passes through its own process environment, never on a command line. Read once, then gone from the environment.
  $value = [Environment]::GetEnvironmentVariable($Name)
  Remove-Item "Env:$Name" -ErrorAction SilentlyContinue
  return $value
}
function Save-UserVariable([string]$Name, [string]$Value) {
  # a Windows user variable, also for this process
  [Environment]::SetEnvironmentVariable($Name, $Value, 'User')
  Set-Item -Path "Env:$Name" -Value $Value
}
function Clear-UserVariable([string]$Name) {
  [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'User')
  Remove-Item "Env:$Name" -ErrorAction SilentlyContinue
}
function Write-InstallStep([int]$Step, [string]$Text) {
  # the same step number and text for the console and for the wizard's progress bar
  Write-Host ""; Write-Host "[$Step/$StepCount] $Text" -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP $Step|$Text"
}
function Close-InstallLog {
  if (-not $FromWizard) { return }
  try { Stop-Transcript | Out-Null } catch { Write-JarvisLog "install log not stopped: $($_.Exception.Message)" }
}
function Exit-Install([string]$Reason) {
  # a required step failed: tell the wizard and end with exit code 1
  Write-Host "ERROR: $Reason" -ForegroundColor Red
  Write-WizardLine $StatusFile "FAIL|$Reason"
  Close-InstallLog
  exit 1
}
function Test-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
function Write-CheckResult([string]$Name, [bool]$Ok, [string]$Hint) {
  if ($Ok) { Write-Host "  OK       $Name" -ForegroundColor Green }
  else     { Write-Host "  MISSING  $Name   ($Hint)" -ForegroundColor Yellow }
}

# ---------- step 1: programs ----------
function Get-MissingProgram([switch]$SkipLmStudio) {
  # the winget ids of the programs that are not there yet; LM Studio is not needed when the AI runs at a provider
  if (-not (Test-Command git))    { 'Git.Git' }
  if (-not (Test-Command uv))     { 'astral-sh.uv' }
  if (-not (Test-Command node))   { 'OpenJS.NodeJS' }
  if (-not (Test-Command rustup)) { 'Rustlang.Rustup' }
  if (-not (Test-Command wt))     { 'Microsoft.WindowsTerminal' }
  if (-not $SkipLmStudio -and -not (Get-LmStudioApp)) { 'ElementLabs.LMStudio' }
}
function Install-MissingProgram([switch]$SkipLmStudio, [switch]$NoAsk) {
  # Ends the script when programs are still missing afterwards (code 10: they are found by a fresh process, 1: the user said no).
  Import-SessionPath
  $need = @(Get-MissingProgram -SkipLmStudio:$SkipLmStudio)
  if ($need.Count -eq 0) { return }
  Write-Host "Missing programs: $($need -join ', ')" -ForegroundColor Yellow
  if (-not $NoAsk -and -not (Read-YesNo "Install them now with winget?")) { Write-Host "Install them yourself, then run this script again."; exit 1 }
  # winget codes that mean "fine": 0 ok, -1978335189 (no newer version), -1978335135 (already installed), 3010 / 1641 (installed, restart pending)
  $wingetOk = @(0, -1978335189, -1978335135, 3010, 1641)
  foreach ($i in $need) {
    winget install --id $i -e --accept-package-agreements --accept-source-agreements
    if ($wingetOk -notcontains $LASTEXITCODE) { Write-JarvisLog "winget install $i ended with code $LASTEXITCODE" }   # the check below decides if it really failed
  }
  Import-SessionPath
  $need = @(Get-MissingProgram -SkipLmStudio:$SkipLmStudio)
  if ($need.Count -eq 0) { return }
  Write-Host "Not found yet after the install: $($need -join ', '). Restarting the setup so Windows picks them up." -ForegroundColor Yellow
  if ($NoAsk) { Write-WizardLine $StatusFile 'RERUN|programs installed' }   # the wizard starts this script again in a fresh process
  else { Write-Host "Close this PowerShell, open a NEW one (so the new programs are found) and run this script again." -ForegroundColor Yellow }
  exit 10
}

# ---------- step 2: settings ----------
function Save-ToolList([string]$Path, [string[]]$Wanted, [string[]]$Unused) {
  # The settings file with the tools of the devices this home has (a tool an earlier run removed comes back) and without the others.
  if (-not (Test-Path $Path)) { Copy-Item "$Repo\config.example.toml" $Path }
  $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
  if ($Wanted -contains 'hue') { $text = Get-TomlWithOneHueTool $text }
  if ($Wanted) { $text = Get-TomlWithListItem $text $Wanted }
  [System.IO.File]::WriteAllText($Path, (Get-TomlWithoutListItem $text $Unused), $JarvisUtf8)
}
function Save-EngineChoice([ValidateSet('lmstudio', 'cloud')][string]$Engine, [string]$Model) {
  # Where the AI runs: "lmstudio", or "cloud" (src\openjarvis\engine\cloud.py: OpenAI, Anthropic, Google and more).
  # config.toml and jarvis-engine.txt (read by start-jarvis.ps1) must always say the same.
  $before = "$(Get-Content $JarvisEngineFile -Raw -ErrorAction SilentlyContinue)".Trim()
  if ($before -and $before -ne $Engine) { Remove-Item $JarvisModelFile -ErrorAction SilentlyContinue }   # a model of the provider means nothing to LM Studio and the other way round
  [System.IO.File]::WriteAllText($JarvisEngineFile, ($Engine + [Environment]::NewLine), $JarvisUtf8)
  $text = [System.IO.File]::ReadAllText($JarvisConfigFile, [System.Text.Encoding]::UTF8)
  [System.IO.File]::WriteAllText($JarvisConfigFile, (Get-TomlWithEngine $text $Engine), $JarvisUtf8)
  if ($Model) { [System.IO.File]::WriteAllText($JarvisModelFile, ($Model + [Environment]::NewLine), $JarvisUtf8) }
}
function Get-ProviderKeyVariable([string]$Provider) {
  # the user variable src\openjarvis\engine\cloud.py reads the key of this provider from
  switch ($Provider) {
    'anthropic' { return 'ANTHROPIC_API_KEY' }
    'google'    { return 'GEMINI_API_KEY' }
    default     { return 'OPENAI_API_KEY' }   # openai, and 'other': an OpenAI-compatible API
  }
}
function Save-ProviderKey([string]$Provider, [string]$Model, [string]$BaseUrl, [string]$ApiKey) {
  # the API key and address of the AI provider, as user variables (never in a file)
  $keyVar = Get-ProviderKeyVariable $Provider
  if ($ApiKey) {
    Save-UserVariable -Name $keyVar -Value $ApiKey
    Write-Host "  The AI runs at $Provider, model $Model. Key saved as the user environment variable $keyVar (never in a file)." -ForegroundColor Green
  } else {
    Write-Host "  No API key was given: Jarvis cannot answer until you set $keyVar yourself." -ForegroundColor Yellow
    Write-JarvisLog 'provider engine chosen but no API key arrived'
  }
  if ($Provider -ne 'other') { Clear-UserVariable 'OPENAI_BASE_URL' }   # else the key of openai would go to the address of an earlier 'other' provider
  elseif ($BaseUrl) {
    Save-UserVariable -Name 'OPENAI_BASE_URL' -Value $BaseUrl
    Write-Host "  API address: $BaseUrl" -ForegroundColor Green
  }
}

# ---------- step 3: Python and web packages ----------
function Invoke-Uv([string[]]$UvArgs) {
  # runs uv with its lines shown and returns its exit code and output
  $log = Join-Path $env:TEMP 'jarvis-uv-step3.log'
  & uv @UvArgs 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $log | Out-Host
  $code = $LASTEXITCODE
  $text = ''
  if (Test-Path $log) { $text = [System.IO.File]::ReadAllText($log) }
  return [pscustomobject]@{ Code = $code; Text = $text }
}
function Repair-UvPythonLink {
  # uv keeps its own Python copies in %APPDATA%\uv\python and makes SHORT ALIAS FOLDERS (cpython-3.13-windows-x86_64-none) that are directory
  # links to the real versioned folder. On some Windows 11 PCs those links cannot be walked and EVERY uv command dies with
  # "The path cannot be traversed because it contains an untrusted mount point. (os error 448)".
  # Deleting an alias link removes only the link, never the real Python folder; uv makes it again.
  $root = Join-Path $env:APPDATA 'uv\python'
  if (-not (Test-Path $root)) { return }
  foreach ($d in @(Get-ChildItem $root -Directory -Force -ErrorAction SilentlyContinue)) {
    if (-not ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
    if (Test-Path (Join-Path $d.FullName 'python.exe') -ErrorAction SilentlyContinue) { continue }
    cmd /c rmdir "$($d.FullName)" 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Host "  removed unreadable Python link: $($d.Name)" -ForegroundColor Yellow }
    Write-JarvisLog "unreadable uv python link $($d.FullName): rmdir ended with code $LASTEXITCODE"
  }
}
function Get-WorkingUvPython {
  # newest REAL (not a link) uv Python folder whose python.exe answers --version, '' when there is none
  $root = Join-Path $env:APPDATA 'uv\python'
  if (-not (Test-Path $root)) { return '' }
  $real = @(Get-ChildItem $root -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)) -and ($_.Name -match '^cpython-3\.\d+\.\d+-') } |
    Sort-Object Name -Descending)
  foreach ($folder in $real) {
    $exe = Join-Path $folder.FullName 'python.exe'
    if (-not (Test-Path $exe)) { continue }
    & $exe --version 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { return $exe }
  }
  return ''
}
function Get-UvSyncArgument {
  # A rerun keeps what is already installed: a plain 'uv sync' removes every hand-added package (Chatterbox, the NVIDIA libraries, the CUDA build
  # of torch) and the voice step then downloads several GB again. --inexact keeps extra packages; a CUDA build of torch (version ends in +cu...)
  # is left alone, else the lockfile's processor-only torch would replace it.
  $syncArgs = @('sync', '--extra', 'server', '--extra', 'speech', '--extra', 'scheduler', '--extra', 'gpu-metrics', '--extra', 'voice')
  $python = Join-Path $Repo '.venv\Scripts\python.exe'
  if (-not (Test-Path $python)) { return $syncArgs }
  $syncArgs += '--inexact'
  $torch = Get-VenvPackageVersion -Python $python -Name 'torch'
  if ($torch -match '\+cu') {
    $syncArgs += @('--no-install-package', 'torch', '--no-install-package', 'torchaudio')
    Write-Host "  Keeping the installed graphics card build of torch ($torch)." -ForegroundColor Green
  }
  # Chatterbox pins transformers/tokenizers; with it installed they stay as they are (the server runs with them too)
  if (Get-VenvPackageVersion -Python $python -Name 'chatterbox-tts') { $syncArgs += @('--no-install-package', 'transformers', '--no-install-package', 'tokenizers') }
  return $syncArgs
}
function Invoke-UvSync {
  # 'uv sync' with a repair of uv's Python links (Windows error 448) when they are the reason it failed. Returns the exit code.
  $syncArgs = @(Get-UvSyncArgument)
  $r = Invoke-Uv $syncArgs
  if ($r.Code -eq 0 -or $r.Text -notmatch 'untrusted mount point|os error 448') { return $r.Code }
  Write-Host "uv's Python links were unreadable (Windows error 448, a known Windows quirk, nothing is lost). Repairing them, then trying again..." -ForegroundColor Cyan
  Write-JarvisLog 'uv sync hit os error 448 (untrusted mount point): repairing uv python links'
  Repair-UvPythonLink
  $r = Invoke-Uv $syncArgs
  if ($r.Code -ne 0) {
    $python = Get-WorkingUvPython
    if ($python) {
      Write-Host "Trying again with the Python copy that works: $python" -ForegroundColor Yellow
      $r = Invoke-Uv ($syncArgs + @('--python', $python))
    }
  }
  if ($r.Code -ne 0) {
    Write-Host "Last try: letting uv download a fresh Python copy..." -ForegroundColor Yellow
    & uv python install 3.12 2>&1 | Out-Host
    $r = Invoke-Uv ($syncArgs + @('--python', '3.12'))
  }
  if ($r.Code -eq 0) { Write-Host "Repair worked." -ForegroundColor Green }
  return $r.Code
}
function Install-PythonPackage {
  $env:UV_LINK_MODE = 'copy'   # the install folder and the uv cache can be on different drives; copy without the "Failed to hardlink" warning
  # A release tag like v1.0-installer breaks the version lookup (hatch-vcs); a fixed build version avoids that for every clone.
  # Only for this project: other packages built from source would get the same version.
  $env:SETUPTOOLS_SCM_PRETEND_VERSION = "1.0.0"
  try { $syncCode = Invoke-UvSync } finally { Remove-Item Env:\SETUPTOOLS_SCM_PRETEND_VERSION -ErrorAction SilentlyContinue }
  if ($syncCode -ne 0) {
    # The packages are missing, so Tado login, the wake word and the HUD cannot be set up.
    # Make the desktop shortcuts anyway and say exactly how to finish, instead of leaving nothing behind.
    try { Save-DesktopShortcut; Write-Host "The desktop shortcuts were made anyway." -ForegroundColor Yellow }
    catch { Write-JarvisLog "shortcuts after the uv failure: $($_.Exception.Message)" }
    Exit-Install "uv sync failed: the Python packages could not be installed. Open a NORMAL PowerShell, run these two commands:  uv cache clean  and  uv python install 3.12  - then run $Repo\install-jarvis.ps1 again."
  }
  # 'uv sync' removes hand-added packages, so these are added afterwards. Always start things with 'uv run --no-sync'.
  uv pip install maxminddb maturin pdfplumber psutil huggingface_hub
  if ($LASTEXITCODE -ne 0) { Exit-Install 'uv pip install failed: the helper packages (maxminddb, psutil ...) are missing.' }
  # Tado support is optional, so this never stops the install. The heating tool needs PyTado.types, which exists only since 1.0; PyPI has that line
  # as pre-releases (1.0.1rc3 ...), and uv takes a pre-release only when the version asked for names one. No older version as a stand-in: it can log in but not switch heating.
  uv pip install "python-tado>=1.0.1rc3,<1.1"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "The Tado package (python-tado) could not be installed. Everything else works; Tado heating stays off until you run this script again." -ForegroundColor Yellow
    Write-JarvisLog "python-tado could not be installed (uv pip install ended with code $LASTEXITCODE)"
  }
}
function Test-RustBuildReady {
  # true when the Windows SDK and the Visual Studio C++ Build Tools are installed
  $sdk = (Test-Path "${env:ProgramFiles(x86)}\Windows Kits\10\Include") -and (Test-Path "${env:ProgramFiles(x86)}\Windows Kits\10\Lib")
  $vsw = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vc = $false
  if (Test-Path $vsw) { $vc = [bool](& $vsw -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null) }
  return ($sdk -and $vc)
}
function Install-RustModule {
  # Optional speed-up module; without the build tools it is skipped quietly (Jarvis works the same).
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { Write-Host "ARM PC: the optional Rust speed-up module is skipped."; return }   # Windows blocks the build there
  if (-not (Test-RustBuildReady)) {
    Write-Host "Optional Rust speed-up module skipped (needs the Visual Studio C++ Build Tools and the Windows SDK). Jarvis works the same without it." -ForegroundColor Gray
    Write-JarvisLog "rust module skipped: C++ build tools or Windows SDK missing"
    return
  }
  # 'minimal' profile: no doc component, so a repeated install cannot collide on share\doc
  $haveStable = ((rustup toolchain list 2>$null) -join ' ') -match 'stable'
  if (-not $haveStable) {
    rustup toolchain install stable --profile minimal 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { rustup toolchain uninstall stable 2>&1 | Out-Null; rustup toolchain install stable --profile minimal 2>&1 | Out-Null }   # one clean retry after a half-written download
  }
  rustup default stable 2>&1 | Out-Null
  $rustLog = Join-Path $JarvisConfigDir 'rust-build.log'
  uv run --no-sync maturin develop -m rust/crates/openjarvis-python/Cargo.toml --release 2>&1 | Out-File -FilePath $rustLog -Encoding ascii
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Optional Rust speed-up module not built (details: $rustLog). Jarvis works the same without it." -ForegroundColor Gray
    Write-JarvisLog "rust module build failed, see $rustLog"
  }
}
function Get-NpmVersion {
  # $null when npm is missing or its answer is not a version
  $text = ("$(npm --version 2>$null)" -split "`n")[0].Trim() -replace '[^0-9.]', ''
  $version = $null
  if ([version]::TryParse($text, [ref]$version)) { return $version }
  return $null
}
function Install-WebPackage {
  # frontend/package.json needs npm >= 11.19.0; the npm that ships with the winget Node can be older. npm 12 needs a newer Node.
  $npmVer = Get-NpmVersion
  if (-not $npmVer -or $npmVer -lt [version]'11.19.0') {
    Write-Host "npm $npmVer is too old for the HUD web packages: updating npm..." -ForegroundColor Yellow
    npm install -g npm@11
    Write-JarvisLog "npm version after update: $(Get-NpmVersion)"
  }
  Push-Location "$Repo\frontend"
  npm install --no-audit --no-fund
  $npmCode = $LASTEXITCODE
  Pop-Location
  if ($npmCode -ne 0) { Exit-Install "npm install failed (code $npmCode): the HUD web packages are missing." }
}
function Save-DesktopShortcut {
  # the two desktop icons
  $shell = New-Object -ComObject WScript.Shell
  $desk = [Environment]::GetFolderPath('Desktop')
  foreach ($sc in @(
      @{ Name = 'Jarvis';      Script = 'start-jarvis.ps1';      Icon = 'assets\jarvis.ico';      Args = '-ExecutionPolicy Bypass -WindowStyle Minimized -File' },
      @{ Name = 'Stop Jarvis'; Script = 'tools\stop-jarvis.ps1'; Icon = 'assets\jarvis-stop.ico'; Args = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File' })) {
    $s = $shell.CreateShortcut("$desk\$($sc.Name).lnk")
    $s.TargetPath = "powershell.exe"
    $s.Arguments = "$($sc.Args) `"$Repo\$($sc.Script)`""
    $s.WorkingDirectory = $Repo
    $ico = Join-Path $Repo $sc.Icon
    if (Test-Path $ico) { $s.IconLocation = $ico } else { $s.IconLocation = "powershell.exe,0" }
    $s.Save()
  }
}

# ---------- step 4: location database ----------
function Expand-GzipFile([string]$Path, [string]$Destination) {
  $in = [IO.File]::OpenRead($Path)
  try {
    $unpacked = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
    $out = [IO.File]::Create($Destination)
    try { $unpacked.CopyTo($out) } finally { $out.Close() }
  } finally { $in.Close() }
}
function Install-LocationDatabase {
  # offline location database for the world map (public download, size-checked); this month's file or one of the two before
  $target = Join-Path $Repo 'tools\dbip.mmdb'
  if (Test-Path $target) { return }
  $packed = "$target.gz"
  $downloaded = $false
  foreach ($m in 0, 1, 2) {
    $month = (Get-Date).AddMonths(-$m).ToString("yyyy-MM")
    try { Invoke-WebRequest "https://download.db-ip.com/free/dbip-city-lite-$month.mmdb.gz" -OutFile $packed -UseBasicParsing; $downloaded = $true; Write-Host "downloaded $month"; break }
    catch { Write-Host "not available: $month"; Write-JarvisLog "location database $month not downloaded: $($_.Exception.Message)" }
  }
  if (-not $downloaded) { Write-Host "Location database not downloaded. The world map works without it; run this script again later." -ForegroundColor Yellow; return }
  # unpacked under another name first: an interrupted run must not leave half a file that the next run takes for the finished one
  $partial = "$target.part"
  try {
    Expand-GzipFile -Path $packed -Destination $partial
    if ((Get-Item $partial).Length -lt 1MB) { throw 'the file is too small' }
    Move-Item $partial $target -Force -ErrorAction Stop
  } catch {
    Write-Host "Location database not usable ($($_.Exception.Message)). The world map works without it; run this script again later." -ForegroundColor Yellow
    Write-JarvisLog "location database not unpacked: $($_.Exception.Message)"
  }
  Remove-Item $packed, $partial -ErrorAction SilentlyContinue
}

# ---------- step 6: language model ----------
function Find-OnlineModel {
  # console only: asks whether to look online, runs tools\model-search.ps1 and asks again before using the result; returns the repo or ''
  if (-not (Read-YesNo "  Optional: look online for a newer model that fits your PC?")) { return '' }
  $resultFile = Join-Path $env:TEMP 'jarvis-models-online.txt'
  Remove-Item $resultFile -Force -ErrorAction SilentlyContinue
  & (Join-Path $Repo 'tools\model-search.ps1') -Out $resultFile
  $best = Get-Content $resultFile -ErrorAction SilentlyContinue | Where-Object { $_ -like 'BEST|*' } | Select-Object -First 1
  if (-not $best) { Write-Host "  Nothing suitable found (or no internet). Continuing with the normal choice." -ForegroundColor Yellow; return '' }
  $bestFields = $best -split '\|'
  Write-Host ("   Found: {0}  (about {1} GB, added {2})" -f $bestFields[1], $bestFields[2], $bestFields[3])
  if (Read-YesNo "  Use it? It is tested after the download and the normal choice is used if the test fails") { return $bestFields[1] }
  return ''
}
function Read-InstalledModel([object[]]$Model) {
  # console only: picks one of the models already in LM Studio; returns its key, or $null for 'download a new one'
  Write-Host "  Models already in LM Studio:"
  for ($i = 0; $i -lt $Model.Count; $i++) { Write-Host ("   {0}) {1}  ({2:N1} GB)" -f ($i + 1), $Model[$i].modelKey, ($Model[$i].sizeBytes / 1GB)) }
  Write-Host "   0) download a new model instead"
  $n = Read-Answer "  Which model should Jarvis use? (number, Enter = 1)"
  if ($n -eq '') { $n = '1' }
  if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $Model.Count) { return $Model[[int]$n - 1].modelKey }
  return $null
}
function Read-ModelTier {
  # console only: asks which size to download, with the one for this PC's graphics memory recommended; $null = none
  $hw = Get-HardwareInfo
  $recommended = (Get-RecommendedModelTier $hw.Vram).Tier
  Write-Host ("  Your PC: GPU memory {0} GB, RAM {1} GB" -f $hw.Vram, $hw.Ram)
  foreach ($t in $JarvisModelTiers) {
    $mark = ''; if ($t.Tier -eq $recommended) { $mark = '   <-- recommended for your PC' }
    Write-Host ("   {0}) about {1} GB  {2} - {3}{4}" -f $t.Tier, $t.Gb, $t.Id, $t.Note, $mark)
  }
  $answer = Read-Answer "  Which one should I download? (1-$($JarvisModelTiers.Count), Enter = $recommended, s = skip)"
  if ($answer -eq '') { $answer = "$recommended" }
  return ($JarvisModelTiers | Where-Object { "$($_.Tier)" -eq $answer } | Select-Object -First 1)
}
function Install-ConsoleModel([string]$Lms, [string]$ModelId, [string]$OnlineRepo, [int]$ModelTier) {
  # One model after the other, the window shows everything. Returns the LM Studio key of the model to use, or $null.
  if (Test-ModelId $ModelId) { return $ModelId }
  $showStep = { param($State, $Text) Write-Host "    ${State}: $Text" }
  if ($OnlineRepo) {
    Write-Host "  Downloading $OnlineRepo (newest model found online, can take a while)..." -ForegroundColor Cyan
    $key = Install-OnlineModel -Lms $Lms -RepoId $OnlineRepo -OnStep $showStep
    if ($key) { Write-Host "  $key passed the tool-call test." -ForegroundColor Green; return $key }
    Write-Host "  $OnlineRepo could not be downloaded or did not pass the tool-call test. Using the normal choice instead." -ForegroundColor Yellow
  }
  $tier = $JarvisModelTiers | Where-Object { $_.Tier -eq $ModelTier } | Select-Object -First 1
  if (-not $tier) {
    $installed = @(Get-DownloadedModelOrNone $Lms)
    if ($installed.Count -gt 0) {
      $key = Read-InstalledModel $installed
      if ($key) { return $key }
    }
    $tier = Read-ModelTier
  }
  if (-not $tier) { Write-Host "  Skipped. Download a model in LM Studio yourself, or run this script again."; return $null }
  Write-Host "  Downloading $($tier.Id) (about $($tier.Gb) GB, can take a while)..." -ForegroundColor Cyan
  $key = Install-TierModel -Lms $Lms -Tier $tier -OnStep $showStep
  if (-not $key) { Write-Host "  Could not confirm the download. Try by hand: lms get $($tier.Id)   (or search in the LM Studio app), then run this script again." -ForegroundColor Yellow }
  return $key
}
function Invoke-BackgroundDownload([string]$Lms, [string]$OnlineRepo, [int]$Tier, [string]$InterimModel) {
  # tools\model-download.ps1 downloads in the BACKGROUND, so the setup continues, the desktop icons exist and Jarvis can be started meanwhile.
  # InterimModel: the model Jarvis uses until the download is done. Returns false when nothing was started.
  if (Test-ModelDownloadActive) {   # two downloads would write the same state file and both load their model at the end
    Write-Host "  The model download of an earlier run is still going on ($((Get-ModelDownloadState).Target)), so no second one is started. For another model run this setup again when it is done." -ForegroundColor Yellow
    Write-WizardLine $StatusFile "STEP 6|Language model: the download of the earlier run continues in the background (watch it in LM Studio)"
    return $false
  }
  $dlArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$Repo\tools\model-download.ps1`"", '-Lms', "`"$Lms`"")
  if ($OnlineRepo) { $dlArgs += '-OnlineModel', $OnlineRepo }
  if ($Tier -ge 1) { $dlArgs += '-ModelTier', "$Tier" }
  if ($InterimModel) { $dlArgs += '-InterimId', $InterimModel }
  Remove-Item $JarvisDownloadStateFile -ErrorAction SilentlyContinue
  Write-Host "  The language model downloads in the background. You can start Jarvis meanwhile; progress: LM Studio (Downloads) and $JarvisDownloadStateFile" -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP 6|Language model: the download continues in the background (watch it in LM Studio)"
  # started through WMI, so it is NOT a child of this script: the wizard ends this script's process tree when the setup is done
  $started = $false
  try {
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('powershell.exe ' + ($dlArgs -join ' ')) } -ErrorAction Stop
    $started = ($r.ReturnValue -eq 0)
  } catch { Write-JarvisLog "model download could not be started through WMI: $($_.Exception.Message)" }
  if (-not $started) { Start-Process powershell.exe -ArgumentList $dlArgs -WindowStyle Hidden }
  Show-LmStudioDownload
  return $true
}
function Show-LmStudioDownload {
  # shows the LM Studio window so the person can watch the download
  $app = Get-LmStudioApp
  if (-not $app) { return }
  Start-Sleep -Seconds 3
  Show-LmStudioWindow -App $app -WaitSeconds 4
  if (-not (Test-LmStudioWindow)) { Show-LmStudioWindow -App $app -WaitSeconds 0 }
}
function Use-LanguageModel([string]$Lms, [string]$Model) {
  # Loads the chosen model and remembers it. Only ONE language model in memory: a rerun does not load the chosen model a second time,
  # and another model loaded earlier (e.g. by the HUD model switch) is unloaded first.
  Write-Host "  Loading $Model (context $(Get-SavedContext $Model))..." -ForegroundColor Cyan
  Write-WizardLine $StatusFile "STEP 6|Loading $Model into memory (this can take a few minutes, please wait)"
  $loaded = @(Get-LoadedModel | ForEach-Object { [string]$_.id })
  if ($loaded.Count -eq 1 -and $loaded[0] -eq $Model) { Write-Host "  $Model is already loaded, skipped." -ForegroundColor Green }
  else {
    if ($loaded.Count -gt 0) { Write-Host "  Unloading the other model(s): $($loaded -join ', ')" -ForegroundColor Cyan }
    Import-LanguageModel -Lms $Lms -Model $Model -UnloadOthers:($loaded.Count -gt 0)
    if ($LASTEXITCODE -ne 0) {
      Write-Host "  $Model did not load now (code $LASTEXITCODE). Jarvis tries it again at the start, then your other models." -ForegroundColor Yellow
      Write-JarvisLog "lms load $Model ended with code $LASTEXITCODE"
    }
  }
  # start-jarvis.ps1 loads this model when none is loaded
  try { [System.IO.File]::WriteAllText($JarvisModelFile, $Model, $JarvisUtf8) }
  catch {
    Write-Host "  The model could not be saved in $JarvisModelFile ($($_.Exception.Message)). Choose it in the HUD, or run this script again." -ForegroundColor Yellow
    Write-JarvisLog "$JarvisModelFile not writable: $($_.Exception.Message)"
    return
  }
  Write-Host "  Model saved: $Model" -ForegroundColor Green
}

# ---------- step 9: smart home ----------
function Save-SonosIp([string]$Ip) {
  # remembers the Sonos speaker address (user variable SONOS_IP); the speaker is controlled directly in the home network, no login needed
  if (-not (Test-IPv4Address $Ip)) { Write-Host "That does not look like an IP address. Skipped Sonos; run this script again." -ForegroundColor Yellow; return }
  Save-UserVariable -Name 'SONOS_IP' -Value $Ip
  Write-Host "Sonos address saved." -ForegroundColor Green
}
function Connect-HueBridge([string]$Ip, [switch]$AskForButton) {
  # Asks the Hue bridge for an app key; the round button on the bridge must have been pressed in the last 30 seconds.
  # The console asks for that press (-AskForButton). The wizard did it already, and there a key of an earlier setup stays.
  if (-not (Test-IPv4Address $Ip)) { Write-Host "That does not look like an IP address. Skipped Hue; run this script again." -ForegroundColor Yellow; return }
  Save-UserVariable -Name 'HUE_BRIDGE_IP' -Value $Ip
  $keyFile = Join-Path $JarvisConfigDir 'hue-key.txt'
  # the installer wizard pre-fills the address from this after a reinstall
  try { [System.IO.File]::WriteAllText((Join-Path $JarvisConfigDir 'hue-ip.txt'), $Ip, $JarvisUtf8) } catch { Write-JarvisLog "could not save the Hue address: $($_.Exception.Message)" }
  if ($AskForButton) { Read-Host "Press the round button on top of the Hue bridge, THEN press Enter here" | Out-Null }
  elseif (Test-Path $keyFile) { Write-Host "Hue key already saved."; return }
  try { $r = Invoke-RestMethod -Method Post -Uri "http://$Ip/api" -Body '{"devicetype":"ironman_jarvis#pc"}' -ContentType 'application/json' }
  catch {
    Write-Host "Could not reach the bridge at $Ip ($($_.Exception.Message)). Check the address and run this script again." -ForegroundColor Yellow
    Write-JarvisLog "Hue bridge not reached: $($_.Exception.Message)"
    return
  }
  if (-not $r[0].success) { Write-Host "Bridge answered: $($r | ConvertTo-Json -Compress)  (did you press the button in time? run this script again)" -ForegroundColor Yellow; return }
  try { [System.IO.File]::WriteAllText($keyFile, $r[0].success.username, $JarvisUtf8); Write-Host "Hue key saved (stays on this PC only)." -ForegroundColor Green }
  catch {
    Write-Host "The Hue key could not be saved in $keyFile ($($_.Exception.Message)). Run this script again." -ForegroundColor Yellow
    Write-JarvisLog "$keyFile not writable: $($_.Exception.Message)"
  }
}
function Get-TadoLoginUrl([string]$Text) {
  # the login page in the output of tado_login.py ('' = not there yet); the address with the code in it is preferred
  $m = [regex]::Match($Text, 'https://[^\s"''<>]*user_code[^\s"''<>]*')
  if (-not $m.Success) { $m = [regex]::Match($Text, 'https://[^\s"''<>]*tado[^\s"''<>]*') }
  return $m.Value.TrimEnd('.', ',', ')')
}
function Wait-TadoLogin([System.Diagnostics.Process]$Process, [string[]]$OutputFile, [string]$NewCodeFlag, [string]$SkipFlag) {
  # Opens the login page and waits until the login ends, a wizard button is pressed or 7 minutes are over. True = the user wants a new code.
  # NewCodeFlag and SkipFlag: the files the two wizard buttons drop.
  $opened = $false
  for ($waited = 2; -not $Process.HasExited; $waited += 2) {
    Start-Sleep -Seconds 2
    if (Test-Path $NewCodeFlag) { Remove-Item $NewCodeFlag -ErrorAction SilentlyContinue; return $true }
    if (Test-Path $SkipFlag) { Remove-Item $SkipFlag -ErrorAction SilentlyContinue; return $false }
    if ($waited -eq 300) { Write-WizardLine $StatusFile "STEP 9|Tado: the code expired. Click new code, or skip (skips by itself in 2 minutes)" }
    if ($waited -ge 420) { return $false }
    if ($opened) { continue }
    $loginUrl = Get-TadoLoginUrl ((Get-Content $OutputFile -ErrorAction SilentlyContinue) -join "`n")
    if ($loginUrl) {
      Write-Host "  Tado login page: $loginUrl"
      try { Start-Process $loginUrl -ErrorAction Stop } catch { Start-Process cmd.exe -ArgumentList '/c', 'start', '', $loginUrl -WindowStyle Hidden }
      $opened = $true
    }
  }
  return $false
}
function Connect-TadoFromWizard {
  # the Tado login without a console: the page opens by itself, the wizard has the buttons
  $tokenFile = Join-Path $JarvisConfigDir 'tado-token.json'
  if (Test-Path $tokenFile) { Write-Host "Tado login already saved."; return }
  $newCodeFlag = "$StatusFile.tado-new"   # the wizard shows two buttons while a "Tado:" step line is up; they drop these files
  $skipFlag = "$StatusFile.tado-skip"
  Remove-Item $newCodeFlag, $skipFlag -ErrorAction SilentlyContinue
  $output = (Join-Path $env:TEMP 'tado-login-out.txt'), (Join-Path $env:TEMP 'tado-login-err.txt')
  do {
    Remove-Item $output -ErrorAction SilentlyContinue
    Write-WizardLine $StatusFile "STEP 9|Tado: sign in on the page that opens, then approve (buttons below: new code, or skip)"
    $env:JARVIS_TADO_NO_BROWSER = '1'   # this script opens the login page itself; without this tado_login.py opens a SECOND tab
    $loginProcess = Start-Process -FilePath uv -ArgumentList 'run', '--no-sync', 'python', '-u', 'tools\tado_login.py' -WorkingDirectory $Repo -RedirectStandardOutput $output[0] -RedirectStandardError $output[1] -NoNewWindow -PassThru
    Remove-Item Env:\JARVIS_TADO_NO_BROWSER -ErrorAction SilentlyContinue
    if (-not $loginProcess) { break }   # uv did not start; its error is already shown
    $again = Wait-TadoLogin -Process $loginProcess -OutputFile $output -NewCodeFlag $newCodeFlag -SkipFlag $skipFlag
    if (-not $loginProcess.HasExited) { taskkill.exe /PID $loginProcess.Id /T /F | Out-Null }
    foreach ($f in $output) { if (Test-Path $f) { Write-Host "  [tado output] $((Get-Content $f -Raw) -replace '\s+', ' ')" } }   # kept in the install log for troubleshooting
  } while ($again)
  if (Test-Path $tokenFile) { Write-Host "Tado login saved." }
  else { Write-Host "Tado is not logged in yet. Set it up later in the HUD: settings (gear) > SMART HOME > TADO LOGIN." -ForegroundColor Yellow }
  Write-WizardLine $StatusFile "STEP 9|Smart home setup finished"
}

# ---------- step 10: fan monitor, web search, other devices, live voice ----------
function Install-FanMonitor([switch]$NoAsk) {
  # needs administrator rights once
  if (Get-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue) { Write-Host "  Fan monitor task already exists, skipped." -ForegroundColor Green; return }
  if (-not $NoAsk -and -not (Read-YesNo "Install the fan monitor for the HUD's fan panel (LibreHardwareMonitor, https://github.com/LibreHardwareMonitor/LibreHardwareMonitor; Windows asks for administrator permission)?")) {
    Write-Host "  Skipped. The HUD works without it."
    return
  }
  $resultFile = Join-Path $env:TEMP 'jarvis-fan-result.txt'
  Remove-Item $resultFile -ErrorAction SilentlyContinue
  try {
    Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ErrorAction Stop -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -ResultFile "{1}"' -f (Join-Path $Repo 'tools\install-fan-monitor.ps1'), $resultFile)
    $result = if (Test-Path $resultFile) { (Get-Content $resultFile -Raw).Trim() } else { 'FAIL|no answer' }
  } catch { $result = 'FAIL|administrator permission was not given' }
  switch ($result) {
    'OK'    { Write-Host "  Fan monitor installed and answering on port $JarvisFanPort." -ForegroundColor Green }
    'NOWEB' { Write-Host "  Fan monitor installed, but its web server did not answer. Open LibreHardwareMonitor once (as administrator), Options > Remote Web Server > Run, turn Run On Windows Startup off." -ForegroundColor Yellow }
    default { Write-Host "  Fan monitor not installed ($($result -replace '^FAIL\|', '')). The HUD works without it; see README, live fan speeds." -ForegroundColor Yellow }
  }
}
function Get-WebSearchKeyVariable {
  # The web search providers and the user variable of their key, as src\openjarvis\tools\web_search.py reads them ('' = no key needed).
  return [ordered]@{ firecrawl = 'FIRECRAWL_API_KEY'; tavily = 'TAVILY_API_KEY'; duckduckgo = ''; youcom = 'YOUDOTCOM_API_KEY'; serply = 'SERPLY_API_KEY' }
}
function Save-WebSearch([string]$Engine, [string]$Key) {
  # Engine: a name of Get-WebSearchKeyVariable, '' = no web search
  if (-not $Engine) { Write-Host "  Web search: off."; return }
  $keyVars = Get-WebSearchKeyVariable
  if (-not $keyVars.Contains($Engine)) {
    Write-Host "  Web search provider '$Engine' is not one Jarvis knows ($($keyVars.Keys -join ', ')). Web search stays off." -ForegroundColor Yellow
    Write-JarvisLog "unknown web search engine '$Engine'"
    return
  }
  $keyVar = $keyVars[$Engine]
  Save-UserVariable -Name 'OPENJARVIS_WEB_SEARCH_ENGINE' -Value $Engine
  if (-not $keyVar) { Write-Host "  Web search: DuckDuckGo (no key needed)." -ForegroundColor Green }
  elseif ($Key) {
    Save-UserVariable -Name $keyVar -Value $Key
    Write-Host "  Web search: $Engine. Key saved as the user environment variable $keyVar (never in a file)." -ForegroundColor Green
  } else { Write-Host "  Web search: $Engine, but no key arrived. A key from an earlier install is kept; otherwise web search stays off." -ForegroundColor Yellow }
}
function Save-OxxifyIp([string]$Ip) {
  if (-not (Test-IPv4Address $Ip)) { Write-Host "  Oxxify skipped: '$Ip' is not an IP address. Run this script again with -WantOxxify -OxxifyIp <address>." -ForegroundColor Yellow; return }
  try { [System.IO.File]::WriteAllText($oxxifyFile, ($Ip + [Environment]::NewLine), $JarvisUtf8) }
  catch {
    Write-Host "  The Oxxify address could not be saved in $oxxifyFile ($($_.Exception.Message)). Run this script again." -ForegroundColor Yellow
    Write-JarvisLog "$oxxifyFile not writable: $($_.Exception.Message)"
    return
  }
  Write-Host "  Oxxify address saved: $Ip" -ForegroundColor Green
  Write-Host "  One step left for Oxxify: in the Jarvis folder run   uv run --no-sync python tools\oxxify.py setup   (it asks for the unit password and writes oxxify.json)." -ForegroundColor Yellow
  Write-JarvisLog 'oxxify address saved; tools\oxxify.py setup still has to be run by hand'
}
function Get-DeviceListJson([string]$Json, [pscustomobject]$Device) {
  # The saved device list (JSON) with this device added; an entry with the same name is replaced. Throws when Json is not readable.
  # ConvertFrom-Json of Windows PowerShell 5 passes a list on as ONE object, so its result goes into a variable before it is filtered.
  $old = $null
  if ($Json) { $old = ConvertFrom-Json $Json }
  $all = @($old | Where-Object { $_ -and $_.name -ne $Device.name }) + $Device
  return (ConvertTo-Json $all -Depth 4)
}
function Save-OtherDevice([string]$Name, [string]$Address, [string]$Purpose) {
  # a device without a step of its own (Matter, MQTT ...): Jarvis learns its name, address and purpose
  if (-not $Name) { Write-Host "  Other device skipped: no name given (-OpenName)." -ForegroundColor Yellow; return }
  $file = Join-Path $JarvisConfigDir 'other-devices.json'
  $device = [pscustomobject]@{ name = $Name; address = $Address; does = $Purpose }
  $old = ''
  if (Test-Path $file) { $old = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) }
  try { $json = Get-DeviceListJson -Json $old -Device $device }
  catch { Copy-UnreadableFile $file; $json = Get-DeviceListJson -Json '' -Device $device }
  try { [System.IO.File]::WriteAllText($file, ($json + [Environment]::NewLine), $JarvisUtf8) }
  catch {
    Write-Host "  The other device could not be saved in $file ($($_.Exception.Message)). Run this script again." -ForegroundColor Yellow
    Write-JarvisLog "$file not writable: $($_.Exception.Message)"
    return
  }
  Write-Host "  Other device saved: $Name ($Address) - $Purpose" -ForegroundColor Green
  Write-Host "  Jarvis knows its name and address now. Do the pairing in its own app (Matter, Home Assistant or your MQTT broker)." -ForegroundColor Yellow
}
function Add-MoodPackage {
  # an engine installed before v1.64 has no funasr yet, the package the mood reading needs
  & $livePy -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('funasr') else 1)"
  if ($LASTEXITCODE -eq 0) { return }
  Write-Host "  Adding the mood package (funasr) to the live voice..."
  uv pip install --python $livePy funasr
  if ($LASTEXITCODE -ne 0) { Write-JarvisLog "funasr did not install (code $LASTEXITCODE): no mood reading"; Write-Host "  The mood package did not install: Jarvis works without mood reading." -ForegroundColor Yellow }
}
function Install-LiveVoice([switch]$IsOnlyVoice) {
  # the optional live voice (Qwen3-TTS streaming + faster-whisper + echo cancel; NVIDIA only)
  if (Test-LiveVoiceReady $liveDir) { Write-Host "  Live voice already installed, skipped." -ForegroundColor Green; Add-MoodPackage; return }
  if (-not (Find-NvidiaSmi)) {
    Write-Host "  Live voice skipped: it needs an NVIDIA graphics card." -ForegroundColor Yellow
    Write-JarvisLog 'live voice chosen but no NVIDIA graphics card found'
    return
  }
  Write-InstallStep 10 "Live voice: installing (about 16 GB, this can take a long time, please wait)"
  $code = 1
  try {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $liveInstaller
    $code = $LASTEXITCODE
  } catch { Write-JarvisLog "live voice install threw: $($_.Exception.Message)" }
  if ($code -eq 0 -and (Test-LiveVoiceReady $liveDir)) { Write-Host "  Live voice installed. In the HUD settings: VOICE > ENGINE > QWEN LIVE (its voice models download on first start)." -ForegroundColor Green; return }
  Write-Host "  Live voice did not install completely (code $code). Jarvis works without it; to retry run: powershell -ExecutionPolicy Bypass -File tools\voice-engine\install.ps1" -ForegroundColor Yellow
  Write-JarvisLog "live voice install failed with code $code"
  # no Kokoro stand-in when the live voice was the choice (one voice only): Jarvis stays without a voice until the retry works
  if ($IsOnlyVoice) { Write-Host "  Jarvis has no voice until the live voice is installed: run the line above (its log: %USERPROFILE%\.openjarvis\logs\live-voice-install.log)." -ForegroundColor Yellow }
}
function Save-HudVoice([switch]$UseLive, [switch]$UseMood) {
  # The HUD speaks with the voice chosen here: QWEN LIVE only when the live voice was picked, else the voice of step 8.
  # (The HUD's own default is QWEN LIVE whenever the engine answers, which also loads the Qwen voice next to the chosen one.)
  $change = @{ qv = [bool]$UseLive }
  if ($UseLive -and $UseMood) { $change['qm'] = $true }   # not ticked: an earlier choice in the HUD stays
  try { Save-HudSetting $change } catch { Write-JarvisLog "hud-settings.json not updated: $($_.Exception.Message)"; return }
  if ($UseLive -and $UseMood) { Write-Host "  Mood reading: on (HUD settings > MOOD)." -ForegroundColor Green }
  if ($UseLive) { Write-Host "  HUD voice engine: QWEN LIVE (switch in the HUD settings, VOICE > ENGINE)." -ForegroundColor Green }
  else { Write-Host "  HUD voice engine: CHATTERBOX / KOKORO as chosen (one voice only)." -ForegroundColor Green }
}

# ========== the setup itself ==========
New-Item -ItemType Directory -Force $JarvisConfigDir | Out-Null
if ($FromWizard) { try { Start-Transcript -Path (Join-Path $JarvisConfigDir 'install-log.txt') -Append | Out-Null } catch { Write-JarvisLog "install log not started: $($_.Exception.Message)" } }
Set-Location $Repo
# start-jarvis.ps1 refuses such a name, so it must not get that far
if ($ApiModel -and -not (Test-ModelId $ApiModel)) { Exit-Install "the model name '$ApiModel' has characters that are not allowed. Run the setup again with the exact model name of your provider." }
# without an address the key of the other provider would be sent to OpenAI; a rerun may use the address saved before
if ($ApiProvider -eq 'other' -and -not $ApiBaseUrl -and -not [Environment]::GetEnvironmentVariable('OPENAI_BASE_URL', 'User')) { Exit-Install "the web address of your AI provider is missing. Run the setup again with -ApiBaseUrl <address>." }

# Wizard: pair with the Hue bridge FIRST (the button press is only valid for about 30 seconds)
if ($FromWizard -and $WantHue) { Write-InstallStep 1 "Philips Hue: pairing with the bridge"; Connect-HueBridge $HueIp }

# ---------- 1. programs ----------
Write-InstallStep 1 "Checking and installing programs (Git, uv, Node.js, Rust, Windows Terminal, LM Studio)"
Install-MissingProgram -SkipLmStudio:$UseCloud -NoAsk:$FromWizard
Write-Host "All programs found." -ForegroundColor Green

# ---------- 2. options and settings file ----------
Write-InstallStep 2 "Writing your settings file"
$useHue   = Confirm-PartWanted -Wanted:$WantHue -NoAsk:$FromWizard -Question "Use Philips Hue Smart Lights? (https://www.philips-hue.com/en-us/explore-hue)"
$useTado  = Confirm-PartWanted -Wanted:$WantTado -NoAsk:$FromWizard -Question "Use Tado Smart Heating? (https://www.tado.com/en)"
$useSonos = Confirm-PartWanted -Wanted:$WantSonos -NoAsk:$FromWizard -Question "Use a Sonos speaker or soundbar? (https://www.sonos.com)"
$useWake  = Confirm-PartWanted -Wanted:$WantWake -NoAsk:$FromWizard -Question "Set up the wake word 'Hey Jarvis' (openWakeWord, https://github.com/dscripka/openWakeWord ; own Python environment, a few minutes)?"
$wanted = @(); $unused = @()
if ($useHue)   { $wanted += 'hue' }           else { $unused += @('hue') + $JarvisLegacyHueTools }
if ($useTado)  { $wanted += 'tado_heating' }  else { $unused += 'tado_heating' }
if ($useSonos) { $wanted += 'sonos_control' } else { $unused += 'sonos_control' }
# there is no question for Oxxify: a saved address says that it was set up by an earlier run
if ($WantOxxify -or (Test-Path $oxxifyFile)) { $wanted += 'oxxify_vent' } else { $unused += 'oxxify_vent' }
try {
  Save-ToolList -Path $JarvisConfigFile -Wanted $wanted -Unused $unused
  if ($UseCloud) {
    Save-EngineChoice -Engine 'cloud' -Model $ApiModel
    if ($FromWizard) { $apiKey = Receive-WizardSecret 'JARVIS_AI_API_KEY' } else { $apiKey = Read-Secret "Paste the API key of your AI provider (typed hidden)" }
    Save-ProviderKey -Provider $ApiProvider -Model $ApiModel -BaseUrl $ApiBaseUrl -ApiKey $apiKey
  } else { Save-EngineChoice -Engine 'lmstudio' }
} catch { Exit-Install "the settings could not be saved in ${JarvisConfigDir}: $($_.Exception.Message)" }
Write-Host "Settings file: $JarvisConfigFile (analytics are OFF in it)" -ForegroundColor Green
& (Join-Path $Repo 'tools\set-home-city.ps1') -City $City -NoAsk:$FromWizard   # ATMOSPHERICS weather; a city that is not found never stops the install
if ($LASTEXITCODE -ne 0) { Write-JarvisLog "home city setup ended with code $LASTEXITCODE" }

# ---------- 3. Python and web packages ----------
Write-InstallStep 3 "Installing Python and web packages (a few minutes)"
Install-PythonPackage
Install-RustModule
Install-WebPackage
Save-DesktopShortcut   # as early as possible: Jarvis can be started now, even while the language model still downloads

# ---------- 4. location database ----------
Write-InstallStep 4 "Downloading the offline location database"
Install-LocationDatabase

# ---------- 5. wake word (optional) ----------
Write-InstallStep 5 "Wake word (optional)"
if ($useWake) {
  & (Join-Path $Repo 'tools\wake-word-setup.ps1')
  if ($LASTEXITCODE -ne 0) { Write-JarvisLog "wake word setup ended with code $LASTEXITCODE" }
}

# ---------- 6. language model (LM Studio; skipped when the AI runs at a provider) ----------
Write-InstallStep 6 "Language model (LM Studio, a download can take a while)"
if (-not (Test-ModelDownloadActive)) { Remove-Item $JarvisDownloadStateFile -ErrorAction SilentlyContinue }   # the result of an earlier run would look like today's (also on the wizard's last page)
$downloadStarted = $false
$chosen = $null
if ($UseCloud) {
  $chosen = $ApiModel
  Write-Host "  Skipped: the AI runs at $ApiProvider over the internet, model $ApiModel." -ForegroundColor Cyan
} else {
  if ($FromWizard -and -not (Get-LmsCommand)) { Enable-LmsCommand }
  $lmsCmd = Get-LmsCommand
  if (-not $lmsCmd) {
    Write-Host "  LM Studio command 'lms' not found. Open LM Studio once, run: lms bootstrap, open a NEW PowerShell and run this script again." -ForegroundColor Yellow
  } else {
    if ((Get-HardwareInfo).Arm) { Enable-ArmLmStudioEngine }
    $online = ''
    if (Test-RepoId $OnlineModel) { $online = $OnlineModel }
    elseif (-not $FromWizard -and -not $ModelId -and $ModelTier -eq 0) { $online = Find-OnlineModel }
    if ($FromWizard) {
      # a model that is already in LM Studio is loaded now; a download (the model found online, or one of the three sizes) runs in the background
      $tierToLoad = 0
      if (Test-ModelId $ModelId) { $chosen = $ModelId } else { $tierToLoad = $ModelTier }
      if ($online -ne '' -or $tierToLoad -ge 1) { $downloadStarted = Invoke-BackgroundDownload -Lms $lmsCmd -OnlineRepo $online -Tier $tierToLoad -InterimModel $chosen }
    } else { $chosen = Install-ConsoleModel -Lms $lmsCmd -ModelId $ModelId -OnlineRepo $online -ModelTier $ModelTier }
    if ($chosen -and -not (Test-ModelId $chosen)) { Write-Host "  Model name has unexpected characters, not used: $chosen" -ForegroundColor Yellow; $chosen = $null }
    if ($chosen) { Use-LanguageModel -Lms $lmsCmd -Model $chosen }
  }
}

# ---------- 7. document search: LM Studio plugin Big RAG (optional; https://lmstudio.ai/mindstudio/big-rag) ----------
Write-InstallStep 7 "Document search (optional)"
$useRag = Confirm-PartWanted -Wanted:$WantRag -NoAsk:$FromWizard -Question "Set up document search over your own files? Indexing is slow and the feature is fussy"
$ragReady = $false
if ($useRag) {
  & (Join-Path $Repo 'tools\document-search-setup.ps1') -DocsDir $RagDocsDir -IndexDir $RagIndexDir -NoAsk:$FromWizard -StatusFile $StatusFile -StatusStep 7
  $ragReady = ($LASTEXITCODE -eq 0)
  if (-not $ragReady) { Write-JarvisLog "document search setup ended with code $LASTEXITCODE" }
}

# ---------- 8. voice: speech recognition (Whisper size) and voice (Kokoro or Chatterbox), each tested after the download ----------
Write-InstallStep 8 "Voice models (a few minutes, much longer for the GPU voice)"
# size of the language model sharing the graphics card, for the recommendation (-1 = guess); while it still downloads: the chosen size
$llmGB = if ($UseCloud) { 0 } else { -1 }
if ($chosen -and -not $UseCloud) {
  $size = (Get-DownloadedModelOrNone $lmsCmd | Where-Object { $_.modelKey -eq $chosen } | Select-Object -First 1).sizeBytes
  if ($size) { $llmGB = [math]::Round($size / 1GB, 1) }
}
if ($llmGB -lt 0 -and $downloadStarted -and $ModelTier -ge 1) { $llmGB = ($JarvisModelTiers | Where-Object { $_.Tier -eq $ModelTier }).Gb }
& "$Repo\tools\voice-setup.ps1" -Repo $Repo -Whisper $WhisperModel -Tts $TtsChoice -VoiceClip $VoiceClip -LlmGB $llmGB -StatusFile $StatusFile -StatusStep 8 -Ask:(-not $FromWizard)
if ($LASTEXITCODE -ne 0) {
  Write-Host "  The voice setup is not complete (see the lines above). To retry run: powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask" -ForegroundColor Yellow
  Write-JarvisLog "voice setup ended with code $LASTEXITCODE"
}
# the voice needs the small English language model of spaCy; install it now (pinned official release) so the first spoken answer does not download it
uv pip install "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl" 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "  spaCy language model not installed (code $LASTEXITCODE). The first spoken answer downloads it." -ForegroundColor Yellow }

# ---------- 9. Hue, Sonos and Tado (optional) ----------
Write-InstallStep 9 "Philips Hue and Tado (optional)"
if ($useHue -and -not $FromWizard) {
  Write-Host "Philips Hue (https://www.philips-hue.com/en-us/explore-hue)"
  if (-not $HueIp) { $HueIp = Read-Answer "IP address of your Hue bridge (Hue app > Settings > Bridge)" }
  Connect-HueBridge -Ip $HueIp -AskForButton
}
if ($useSonos) {
  if (-not $SonosIp -and -not $FromWizard) { $SonosIp = Read-Answer "IP address of your Sonos speaker (Sonos app > Settings > System > About My System)" }
  Save-SonosIp $SonosIp
}
if ($useTado) {
  Write-Host "Tado login (https://www.tado.com/en): a link appears. Open it in your browser, SIGN IN to your Tado account first (the confirm button does nothing before that), then approve the login (within 5 minutes)."
  if ($FromWizard) { Connect-TadoFromWizard } else { uv run --no-sync python tools\tado_login.py }
}

# ---------- 10. fan monitor, web search, other devices, live voice (all optional) ----------
Write-InstallStep 10 "Fan monitor (Windows asks for administrator permission once)"
Install-FanMonitor -NoAsk:$FromWizard
Write-InstallStep 10 "Web search and your other devices"
$searchEngine = $WebSearchEngine.Trim().ToLower()
if ($FromWizard) { $searchKey = Receive-WizardSecret 'JARVIS_WEBSEARCH_KEY' }
else {
  $searchKey = ''
  $searchKeyVars = Get-WebSearchKeyVariable
  if (-not $searchEngine) { $searchEngine = (Read-Answer "Web search provider: $($searchKeyVars.Keys -join ', ') (Enter to skip)").ToLower() }
  if ($searchKeyVars[$searchEngine]) { $searchKey = Read-Secret "Paste the API key for $searchEngine (typed hidden, Enter to skip)" }
}
Save-WebSearch -Engine $searchEngine -Key $searchKey
if ($WantOxxify) { Save-OxxifyIp $OxxifyIp }
if ($WantOpenDevice) { Save-OtherDevice -Name $OpenName -Address $OpenAddr -Purpose $OpenWhat }

$onlyLiveVoice = ($TtsChoice -eq 'live')
if (-not $FromWizard -and (Find-NvidiaSmi)) {
  # console: 'Qwen live voice only' picked in step 8 is saved as "the server has no voice"
  $onlyLiveVoice = ((Get-SpeechValue "$(Get-Content $JarvisConfigFile -Raw -ErrorAction SilentlyContinue)" 'tts_backend') -eq 'none')
}
$useLive = (Test-Path $liveInstaller) -and ($WantLiveVoice -or $onlyLiveVoice)
$useMood = [bool]$WantMood
if ($useLive -and -not $useMood -and -not $FromWizard -and (Find-NvidiaSmi)) { $useMood = Read-YesNo "  Let Jarvis read your mood from your voice and answer in a fitting tone? (2 GB download at the first start, about 0.9 GB graphics memory)" }
if ($useLive) { Install-LiveVoice -IsOnlyVoice:$onlyLiveVoice }
if (Test-LiveVoiceReady $liveDir) { Save-HudVoice -UseLive:$useLive -UseMood:$useMood }

# ---------- final checks ----------
$download = Get-ModelDownloadState   # of this run, or of an earlier one that was still going on in step 6
$modelPending = Test-ModelDownloadActive
$modelOk = [bool]$chosen -or $modelPending -or ($download -and $download.State -eq 'done')
Write-Host ""; Write-Host "Checks:" -ForegroundColor Cyan
if (-not $UseCloud) { Write-CheckResult -Name "lms (LM Studio command)" -Ok ([bool](Get-LmsCommand)) -Hint "open LM Studio once, then run: lms bootstrap" }
Write-CheckResult -Name "nvidia-smi" -Ok ([bool](Find-NvidiaSmi)) -Hint "no NVIDIA GPU: the GPU gauges will not work, the rest does"
Write-CheckResult -Name "settings file" -Ok (Test-Path $JarvisConfigFile) -Hint "rerun this script"
Write-CheckResult -Name "wake word" -Ok (Test-WakeWordReady "$Repo\tools\npu") -Hint "optional"
Write-CheckResult -Name "live voice" -Ok (Test-LiveVoiceReady $liveDir) -Hint "optional, NVIDIA only: tools\voice-engine\install.ps1"
Write-CheckResult -Name "language model" -Ok $modelOk -Hint "choose one in step 6 (run this script again) or load one in LM Studio"
if ($modelPending -and -not $chosen) { Write-Host "  (the language model is still downloading in the background: see LM Studio)" -ForegroundColor Cyan }
Write-Host ""
Write-Host "Still to do by hand:" -ForegroundColor Yellow
$todo = @()
if (-not $UseCloud -and -not (Get-LmsCommand)) { $todo += "Open LM Studio once, then in PowerShell run: lms bootstrap  (open a NEW PowerShell afterwards)" }
if (-not $modelOk) { $todo += "Language model: none chosen yet. Run this script again." }
$todo += "Double-click the Jarvis icon on your desktop. In your browser allow the microphone and remember the decision."
if ($ragReady) {
  $todo += @(
    "Document search (Big RAG): the documents and index folders are already saved (step 7). In LM Studio open a chat and enable the Big RAG plugin;"
    "if its settings show empty folders, copy them from the lines in step 7. Send one message to start indexing (slow)."
    "Then in the Jarvis folder run: uv run --no-sync python tools\ragcache.py   (see README, Document search)") -join "`n    "
} elseif ($useRag) { $todo += "Document search is NOT set up yet (see step 7). To retry run: powershell -ExecutionPolicy Bypass -File tools\document-search-setup.ps1" }
else { $todo += "Optional document search: run this script again and answer y in step 7 (README, Document search)." }
for ($i = 0; $i -lt $todo.Count; $i++) { Write-Host " $($i + 1). $($todo[$i])" }
if (Test-Path $JarvisLogFile) { Write-Host "Notes about skipped or failed optional parts: $JarvisLogFile" }
Write-Host "Done." -ForegroundColor Green
Write-WizardLine $StatusFile 'DONE|finished'
Close-InstallLog
exit 0
