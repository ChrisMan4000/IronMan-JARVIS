# Shared helpers for the IronMan J.A.R.V.I.S. PowerShell scripts. Dot-source it; it only defines constants and functions.
#   . (Join-Path $PSScriptRoot 'jarvis-common.ps1')            from tools\
#   . (Join-Path $PSScriptRoot 'tools\jarvis-common.ps1')      from the project folder
# The Windows installer wizard copies this file into its temp folder next to list-llms.ps1, voice-rec.ps1 and model-search.ps1,
# so everything those three need must be in this file. Settings files, LM Studio's models, processes, windows and the status list have their own jarvis-*.ps1.
# Works in Windows PowerShell 5.1 and PowerShell 7. Tests: tests\powershell\jarvis-common.Tests.ps1 (Pester 3.4 syntax).
# All names start with Jarvis so dot-sourcing never overwrites a variable of the calling script; the constants are set with $script:
# because they are meant for that calling script (read them as $JarvisModelTiers etc.).

# A model id ends up inside command lines (lms load, jarvis serve), so only these characters are allowed.
$script:JarvisModelIdPattern = '^[A-Za-z0-9._:/@+-]+$'
# A Hugging Face repository, "owner/name".
$script:JarvisRepoIdPattern = '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'
# A model file in it that can be downloaded by itself: at the top level (split models are in folders), not a picture part (mmproj), and with
# a name that is safe in a path and a command line.
$script:JarvisGgufFilePattern = '^(?!.*mmproj)[A-Za-z0-9._+-]+\.gguf$'

# The three language model sizes the installer offers. MinVram: NVIDIA graphics memory (GB) needed for the recommendation.
# Key: the model key LM Studio shows after the download (a Hugging Face repo gets a shorter key).
$script:JarvisModelTiers = @(
  [pscustomobject]@{ Tier = 1; Id = 'lmstudio-community/Qwen3.5-2B-GGUF'; Key = 'qwen3.5-2b';                 Gb = 1.5;  MinVram = 0
                     Note = 'small and fast, for PCs without a graphics card (answers in about 10 s on a Snapdragon laptop)' }
  [pscustomobject]@{ Tier = 2; Id = 'google/gemma-4-12b-qat';             Key = 'google/gemma-4-12b-qat';     Gb = 6.7;  MinVram = 10
                     Note = 'good balance for 12-16 GB graphics cards' }
  [pscustomobject]@{ Tier = 3; Id = 'google/gemma-4-26b-a4b-qat';         Key = 'google/gemma-4-26b-a4b-qat'; Gb = 14.6; MinVram = 22
                     Note = 'best quality, the default (needs about 24 GB or more GPU memory)' }
)

# Everything Jarvis runs: listening ports and the command lines of its programs (stop-jarvis.ps1, services.ps1, the fan watcher).
$script:JarvisServerPort = 8000                              # Jarvis server (own terminal tab, started by start-jarvis.ps1)
# the helper programs, run by tools\services.ps1
$script:JarvisHudPort = 5173                                 # HUD web server
$script:JarvisStatsPort = 8765                               # helper (PC stats, smart home, search for the HUD)
$script:JarvisWakePort = 8766                                # wake word
$script:JarvisGatewayPort = 8443                             # LAN gateway
$script:JarvisLiveVoicePort = 8767                           # live voice
$script:JarvisHelperPorts = $JarvisHudPort, $JarvisStatsPort, $JarvisWakePort, $JarvisGatewayPort, $JarvisLiveVoicePort
$script:JarvisServicePorts = @($JarvisServerPort) + $JarvisHelperPorts
$script:JarvisLmStudioPort = 1234
$script:JarvisFanPort = 8085                                 # web server of LibreHardwareMonitor (optional fan monitor)
# command lines of the programs tools\services.ps1 starts, and of the supervisor and the server themselves
$script:JarvisHelperProcessPattern = 'backup-watch\.ps1|hwstats\.py|wake_service\.py|gateway\.py|jarvis_voice\.hud_server'
$script:JarvisProcessPattern = 'services\.ps1|serve-tab\.ps1|jarvis serve|' + $JarvisHelperProcessPattern
# Windows user variables the installer can set (the uninstallers remove them, start-jarvis.ps1 reads them again).
$script:JarvisUserEnvVars = 'HUE_BRIDGE_IP', 'SONOS_IP', 'FIRECRAWL_API_KEY', 'OPENJARVIS_WEB_SEARCH_ENGINE', 'SERPLY_API_KEY', 'JARVIS_DOC_ROOT',
  'TAVILY_API_KEY', 'YOUDOTCOM_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENAI_BASE_URL'
# Names of things made in Windows by the optional parts (fan monitor, LAN gateway).
$script:JarvisFanTaskName = 'LibreHardwareMonitor Hidden'
$script:JarvisFanFirewallRule = "Block LHM $JarvisFanPort from network"
$script:JarvisFanFolder = 'C:\Program Files\LibreHardwareMonitor'
$script:JarvisFanMarker = 'installed-by-ironman-jarvis.txt'                             # in that folder: this setup installed it, so it may be deleted again
$script:JarvisLiveVoiceMarker = 'jarvis-voice-ready.txt'                                # in the .venv of the live voice, see Test-LiveVoiceReady
$script:JarvisGatewayFirewallRule = "Jarvis Gateway $JarvisGatewayPort LAN"

$script:JarvisConfigDir = Join-Path $env:USERPROFILE '.openjarvis'
$script:JarvisConfigFile = Join-Path $JarvisConfigDir 'config.toml'
$script:JarvisHudSettingsFile = Join-Path $JarvisConfigDir 'hud-settings.json'
$script:JarvisEngineFile = Join-Path $JarvisConfigDir 'jarvis-engine.txt'              # where the AI runs: lmstudio or cloud
$script:JarvisModelFile = Join-Path $JarvisConfigDir 'jarvis-model.txt'                # the model Jarvis uses
$script:JarvisGatewayDir = Join-Path $JarvisConfigDir 'gateway'                        # password and certificate of the LAN gateway
$script:JarvisDownloadStateFile = Join-Path $JarvisConfigDir 'model-download.txt'      # see Get-ModelDownloadState in jarvis-models.ps1
$script:JarvisFanStopFlag = Join-Path $JarvisConfigDir 'stop-lhm.flag'                 # stop-jarvis.ps1 creates it, the fan watcher then ends LibreHardwareMonitor
$script:JarvisUtf8 = New-Object System.Text.UTF8Encoding($false)                       # UTF-8 without the byte order mark

# Exit codes of all Jarvis scripts: 0 = done (also when an optional part was skipped on purpose), 1 = failed or not done,
# 10 = install-jarvis.ps1 asks to be started again in a fresh process (new programs were installed).

# Whisper sizes for speech recognition (faster-whisper): download GB, rough graphics memory GB (float16).
# The installer wizard gets this list through tools\voice-rec.ps1. Links: https://github.com/SYSTRAN/faster-whisper
$script:JarvisWhisperOptions = @(
  [pscustomobject]@{ Id = 'tiny';     Download = 0.08; Vram = 1;   Note = 'fastest, makes many mistakes' }
  [pscustomobject]@{ Id = 'base';     Download = 0.15; Vram = 1;   Note = 'fine for clear speech on weak PCs' }
  [pscustomobject]@{ Id = 'small';    Download = 0.5;  Vram = 2;   Note = 'good balance' }
  [pscustomobject]@{ Id = 'medium';   Download = 1.5;  Vram = 3.5; Note = 'very accurate' }
  [pscustomobject]@{ Id = 'large-v3'; Download = 3.1;  Vram = 5;   Note = 'most accurate, needs a strong NVIDIA card' }
)
$script:JarvisWhisperIds = @($JarvisWhisperOptions | ForEach-Object { $_.Id })
# The voices to choose from. Kokoro runs on any PC, the others need an NVIDIA card; Chatterbox can copy a voice clip.
$script:JarvisVoiceOptions = @(
  [pscustomobject]@{ Id = 'kokoro';           Text = 'Kokoro' }
  [pscustomobject]@{ Id = 'chatterbox';       Text = 'Chatterbox Multilingual V3   (newest, 23 languages, about 4 GB graphics memory)' }
  [pscustomobject]@{ Id = 'chatterbox-v2';    Text = 'Chatterbox Multilingual V2   (older weights, 23 languages, about 4 GB graphics memory)' }
  [pscustomobject]@{ Id = 'chatterbox-turbo'; Text = 'Chatterbox Turbo   (English only, lighter and faster, about 3 GB graphics memory)' }
  [pscustomobject]@{ Id = 'live';             Text = 'Qwen live voice only   (you can talk over it; installed in a later step, about 16 GB; no Chatterbox, no Kokoro)' }
)
$script:JarvisVoiceIds = @($JarvisVoiceOptions | ForEach-Object { $_.Id })

# 'uv pip install' arguments for the NVIDIA graphics card, the same for the server and for the live voice.
$script:JarvisCudaTorchArgs = 'torch>=2.7', 'torchaudio>=2.7', '--index-url', 'https://download.pytorch.org/whl/cu128'
$script:JarvisCudaLibraries = 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12==9.*'
$script:JarvisLogFile = Join-Path $JarvisConfigDir 'logs\scripts.log'

function Write-JarvisLog([string]$Message) {
  # Notes a problem the script works around (a failed optional step) in %USERPROFILE%\.openjarvis\logs\scripts.log.
  # Never throws: logging must not break the script that calls it.
  try {
    $dir = Split-Path $JarvisLogFile -Parent
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $caller = 'console'; $stack = @(Get-PSCallStack); if ($stack.Count -gt 1 -and $stack[1].ScriptName) { $caller = Split-Path $stack[1].ScriptName -Leaf }
    [System.IO.File]::AppendAllText($JarvisLogFile, ('{0} [{1}] {2}{3}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $caller, $Message, [Environment]::NewLine))
  } catch { Write-Warning "Jarvis log not writable ($JarvisLogFile): $Message" }
}

function Write-WizardLine([string]$Path, [string]$Line) {
  # One line for the Windows installer wizard (status file or result file). No file given: nothing to do.
  if (-not $Path) { return }
  try { [System.IO.File]::AppendAllText($Path, $Line + "`r`n") } catch { Write-JarvisLog "wizard file $Path not writable: $($_.Exception.Message)" }
}

function Read-YesNo {
  [OutputType([bool])]
  param([string]$Question)
  $a = Read-Host "$Question (y/n)"
  return ($a -match '^\s*y')
}

function Read-Answer {
  [OutputType([string])]
  param([string]$Question)
  # what was typed, without spaces around it; '' for just Enter
  return ([string](Read-Host $Question)).Trim()
}

function Test-IsAdministrator {
  [OutputType([bool])]
  param()
  return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-CloudEngine {
  [OutputType([bool])]
  param()
  # true when the AI runs at a provider: Jarvis then leaves LM Studio alone
  return ("$(Get-Content $JarvisEngineFile -Raw -ErrorAction SilentlyContinue)".Trim() -eq 'cloud')
}

function Test-SignedInUser {
  [OutputType([bool])]
  param()
  # False when an elevated script runs under another account than the one signed in to Windows: a standard user typed the password of an
  # administrator. Known from the owner of this session's desktop (explorer.exe); true when there is none.
  $session = (Get-Process -Id $PID).SessionId
  $owner = @(Get-Process -Name explorer -IncludeUserName -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.UserName } | ForEach-Object { $_.UserName })
  return ($owner.Count -eq 0 -or $owner -contains [Security.Principal.WindowsIdentity]::GetCurrent().Name)
}

function Test-ModelId {
  [OutputType([bool])]
  param([string]$Id)
  return ($Id -match $JarvisModelIdPattern)
}

function Test-RepoId {
  [OutputType([bool])]
  param([string]$Id)
  return ($Id -match $JarvisRepoIdPattern)
}

function Test-IPv4Address {
  [OutputType([bool])]
  param([string]$Address)
  # four numbers from 0 to 255
  if ($Address -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { return $false }
  return (@($Address -split '\.' | Where-Object { [int]$_ -gt 255 }).Count -eq 0)
}

function Test-FirewallRule {
  [OutputType([bool])]
  param([string]$Name)
  netsh advfirewall firewall show rule name="$Name" 2>&1 | Out-Null
  return ($LASTEXITCODE -eq 0)
}

function Get-HomeNetworkAddress {
  [OutputType([string])]
  param()
  # this PC's IPv4 address in the home network, or $null without a connection; the first one when the adapter has several
  $adapter = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  return ($adapter.IPv4Address | Select-Object -First 1).IPAddress
}

function Import-SessionPath {
  # Reads the search path from the registry again: programs installed a minute ago (also by an earlier run) are missing in a process
  # that was started from an old parent such as the installer wizard.
  $parts = [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path
  $env:Path = $parts -join ';'
}

function Test-JarvisProjectFolder {
  [OutputType([bool])]
  param([string]$Path)
  # True only for the project folder itself. Guards the recursive delete in uninstall-jarvis.ps1.
  if ($Path -notmatch '^([A-Za-z]:)?[\\/]') { return $false }   # full paths only: 'C:' or '.' would mean the current folder
  $slashes = [char[]]'\/'
  $full = [IO.Path]::GetFullPath($Path).TrimEnd($slashes)
  if ($full -eq [IO.Path]::GetPathRoot($full + '\').TrimEnd($slashes)) { return $false }   # a drive root
  # never the user folder, Windows or Program Files, and no folder above one of them
  foreach ($folder in $env:USERPROFILE, $env:windir, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432) {
    if ($folder -and ([IO.Path]::GetFullPath($folder).TrimEnd($slashes) + '\').Replace('/', '\').StartsWith($full.Replace('/', '\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $false }
  }
  return ((Test-Path (Join-Path $full 'start-jarvis.ps1')) -and (Test-Path (Join-Path $full 'src\openjarvis')))
}

function Get-VenvPackageVersion {
  [OutputType([string])]
  param([string]$Python, [string]$Name)
  # version of a package in that Python environment, '' when it (or the environment) is not installed
  if (-not (Test-Path $Python)) { return '' }
  return ("$(& $Python -c "import importlib.metadata as m; print(m.version('$Name'))" 2>$null)").Trim()
}

function Test-WakeWordReady {
  [OutputType([bool])]
  param([string]$NpuDir)
  # True when the wake word environment is complete: the installer's marker file, or (setups from before the marker)
  # Python, the openwakeword package and the "hey jarvis" model file.
  if (Test-Path (Join-Path $NpuDir '.venv\jarvis-wake-ready.txt')) { return $true }
  $pkg = Join-Path $NpuDir '.venv\Lib\site-packages\openwakeword'
  return ((Test-Path (Join-Path $NpuDir '.venv\Scripts\python.exe')) -and (Test-Path (Join-Path $pkg '__init__.py')) -and (Test-Path (Join-Path $pkg 'resources\models\hey_jarvis_v0.1.onnx')))
}

function Test-LiveVoiceReady {
  [OutputType([bool])]
  param([string]$EngineDir)
  # True when the live voice (tools\voice-engine) is installed completely. Its install.ps1 keeps 'unfinished' or 'complete' in the marker file;
  # setups from before the marker count when the packages of the last install step are there.
  $venv = Join-Path $EngineDir '.venv'
  if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) { return $false }
  $marker = Join-Path $venv $JarvisLiveVoiceMarker
  if (Test-Path $marker) { return ("$(Get-Content $marker -Raw -ErrorAction SilentlyContinue)".Trim() -eq 'complete') }
  $packages = Join-Path $venv 'Lib\site-packages'
  return ((Test-Path (Join-Path $packages 'qwen_tts')) -and (Test-Path (Join-Path $packages 'faster_whisper')))
}

function Get-LmStudioApp {
  [OutputType([string])]
  param()
  # Path of the LM Studio app, or $null. A leftover ~\.lmstudio folder of an uninstalled LM Studio does not count.
  $paths = "$env:LOCALAPPDATA\Programs\LM Studio\LM Studio.exe", "$env:ProgramFiles\LM Studio\LM Studio.exe", "${env:ProgramFiles(x86)}\LM Studio\LM Studio.exe"
  return ($paths | Where-Object { Test-Path $_ } | Select-Object -First 1)
}

function Get-LmsCommand {
  [OutputType([string])]
  param()
  # LM Studio's command line tool: 'lms' when it is on PATH, else its default place, else $null (LM Studio not started once yet).
  if (Get-Command lms -ErrorAction SilentlyContinue) { return 'lms' }
  $f = Join-Path $env:USERPROFILE '.lmstudio\bin\lms.exe'
  if (Test-Path $f) { return $f }
  return $null
}

function ConvertFrom-LmsList {
  [OutputType([pscustomobject])]
  param([string]$Json, [ValidateSet('llm', 'embedding')][string]$Type = 'llm')
  # The output of 'lms ls --json' as objects (modelKey, sizeBytes, ...), only the given type.
  # Windows PowerShell 5 returns a JSON array as ONE object, so it is looped over instead of piped.
  $out = @()
  if (-not $Json) { return }
  foreach ($m in (ConvertFrom-Json $Json)) { if ($m.type -eq $Type -and $m.modelKey) { $out += $m } }
  return $out   # callers wrap the call in @( ) to always get a list
}

function Get-DownloadedModel {
  [OutputType([pscustomobject])]
  param([string]$Lms, [ValidateSet('llm', 'embedding')][string]$Type = 'llm')
  # Models on this PC's disk, from LM Studio's command line tool (see ConvertFrom-LmsList); Get-LmStudioModel asks the running server instead.
  # Empty without lms; throws when lms fails, so a failed call is never taken for a PC without models. Callers wrap the call in @( ) to always get a list.
  if (-not $Lms) { return }
  $json = (& $Lms ls --json 2>$null) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "lms ls failed with code $LASTEXITCODE" }
  return (ConvertFrom-LmsList $json $Type)
}

function Get-DownloadedModelOrNone {
  [OutputType([pscustomobject])]
  param([string]$Lms, [ValidateSet('llm', 'embedding')][string]$Type = 'llm')
  # Get-DownloadedModel for callers that can go on without the list: a failure is only noted in the log.
  try { return (Get-DownloadedModel $Lms $Type) } catch { Write-JarvisLog "model list of LM Studio not readable: $($_.Exception.Message)" }
}

function Get-LmStudioModel {
  [OutputType([pscustomobject])]
  param([int]$TimeoutSec = 5)
  # Every model LM Studio's server lists (id, type, state, loaded_context_length ...). Throws when the server does not answer.
  # Callers wrap the call in @( ) to always get a list.
  return (Invoke-RestMethod "http://127.0.0.1:$JarvisLmStudioPort/api/v0/models" -TimeoutSec $TimeoutSec).data
}

function Select-LoadedModel {
  [OutputType([pscustomobject])]
  param([object[]]$Model)
  # The language models in memory out of the list of Get-LmStudioModel (an embedding model does not count).
  return ($Model | Where-Object { $_.state -eq 'loaded' -and $_.type -in 'llm', 'vlm' })
}

function Get-LoadedModel {
  [OutputType([pscustomobject])]
  param()
  # The language models LM Studio has loaded right now; nothing when there is none or LM Studio does not answer.
  # Callers wrap the call in @( ) to always get a list.
  try { return (Select-LoadedModel @(Get-LmStudioModel)) } catch { Write-JarvisLog "LM Studio model list not readable: $($_.Exception.Message)" }
}

function Find-NvidiaSmi {
  [OutputType([string])]
  param()
  # nvidia-smi.exe: on PATH, or where the NVIDIA driver puts it (also seen from a 32-bit process such as the installer wizard).
  $c = (Get-Command nvidia-smi -ErrorAction SilentlyContinue).Source
  if ($c) { return $c }
  foreach ($p in "$env:windir\Sysnative\nvidia-smi.exe", "$env:windir\System32\nvidia-smi.exe", "$env:ProgramW6432\NVIDIA Corporation\NVSMI\nvidia-smi.exe") { if (Test-Path $p) { return $p } }
  return $null
}

function Get-HardwareInfo {
  [OutputType([pscustomobject])]
  param()
  # Vram: NVIDIA graphics memory in GB (0 without NVIDIA card), Ram: GB, Nvidia/Arm: true or false. Read-only.
  $vram = 0
  $smi = Find-NvidiaSmi
  if ($smi) {
    $v = @(& $smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null)[0]   # first card
    if ($LASTEXITCODE -eq 0 -and "$v".Trim() -match '^\d+(\.\d+)?$') { $vram = [math]::Round([double]::Parse("$v".Trim(), [Globalization.CultureInfo]::InvariantCulture) / 1024) }
    else { Write-JarvisLog "nvidia-smi gave no memory size (code $LASTEXITCODE): $v" }
  }
  $ram = 0
  try { $ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } catch { Write-JarvisLog "RAM size not readable: $($_.Exception.Message)" }
  $arm = ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') -or ($env:PROCESSOR_ARCHITEW6432 -eq 'ARM64')
  return [pscustomobject]@{ Vram = $vram; Ram = $ram; Nvidia = ($vram -gt 0); Arm = $arm }
}

function Get-RecommendedModelTier {
  [OutputType([pscustomobject])]
  param([double]$Vram)
  # The biggest tier that fits the graphics memory. No NVIDIA card (0 GB): the small model, bigger ones are far too slow on the processor.
  return ($JarvisModelTiers | Where-Object { $Vram -ge $_.MinVram } | Select-Object -Last 1)
}

function Get-VoiceRecommendation {
  [OutputType([pscustomobject])]
  param([pscustomobject]$Hardware, [double]$LlmGB = -1)
  # Whisper size, device and voice for this PC (Hardware: from Get-HardwareInfo). LlmGB: size of the language model sharing the graphics card (-1 = guess from the card, 0 = none, the AI runs at a provider).
  # The memory numbers are rough estimates (measured on an RTX 5090: Whisper large-v3 plus Chatterbox used about 8 GB together).
  if ($LlmGB -lt 0) { $LlmGB = (Get-RecommendedModelTier $Hardware.Vram).Gb }
  # the language model needs its file size plus about 1.5 GB for the context (26B model: file 14.6 GB, measured 15.9 GB)
  $free = [double]$Hardware.Vram
  if ($LlmGB -gt 0) { $free -= $LlmGB + 1.5 }
  # Chatterbox Multilingual V3 about 4 GB, Turbo (English only) about 3 GB, each + Whisper small or more + safety margin
  $tts = 'kokoro'; $ttsGb = 0
  if ($Hardware.Nvidia -and ($free -ge 9)) { $tts = 'chatterbox'; $ttsGb = 4 }
  elseif ($Hardware.Nvidia -and ($free -ge 6)) { $tts = 'chatterbox-turbo'; $ttsGb = 3 }
  $avail = $free - $ttsGb - 1
  $gpuOk = ($Hardware.Nvidia -and ($free -ge 2))
  if ($gpuOk) {
    $whisper = ($JarvisWhisperOptions | Where-Object { $_.Id -ne 'tiny' -and $_.Vram -le $avail } | Select-Object -Last 1).Id   # base always fits: at least 1 GB is left here
    $dev = 'cuda'; $comp = 'float16'
  } else {
    # no usable NVIDIA memory: the processor does the work (int8). ARM and PCs with under 16 GB RAM get the lighter size.
    if ($Hardware.Arm -or ($Hardware.Ram -gt 0 -and $Hardware.Ram -lt 16)) { $whisper = 'base' } else { $whisper = 'small' }
    $dev = 'cpu'; $comp = 'int8'
  }
  return [pscustomobject]@{ Whisper = $whisper; Device = $dev; Compute = $comp; Tts = $tts; Free = [math]::Round($free, 1); GpuOk = $gpuOk }
}
