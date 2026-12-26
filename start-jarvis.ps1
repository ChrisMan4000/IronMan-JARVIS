# start-jarvis.ps1 - starts everything for Jarvis in order:
# the Services tab (HUD web server 5173, helper 8765, wake word 8766 ...) -> browser -> LM Studio -> model -> Jarvis server (8000) -> warm-up.
# Every model id is checked with Test-ModelId before it is put into a command line (lms load, jarvis serve).
# -KeepContext: use an already loaded model as it is, even when its context size differs from the one saved in the HUD.
param([switch]$KeepContext)
$Repo = $PSScriptRoot   # the folder this script lives in
. (Join-Path $Repo 'tools\jarvis-models.ps1')
. (Join-Path $Repo 'tools\jarvis-settings.ps1')
. (Join-Path $Repo 'tools\jarvis-window.ps1')
# Settings the installer saved as Windows user variables (web search key, Hue address ...) are only seen by programs started AFTER they were set;
# a desktop icon starts this script from Explorer, which still has the old list. Read them again so the server always gets them.
foreach ($n in $JarvisUserEnvVars) { $v = [Environment]::GetEnvironmentVariable($n, 'User'); if ($v) { Set-Item -Path "Env:$n" -Value $v } }

function Wait-For([string]$Url, [string]$Name, [int]$TimeoutSec = 180) {
  # asks a web address every 2 seconds until it answers (or the time runs out)
  Write-Host "Waiting for $name..." -ForegroundColor Cyan
  $end = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $end) {
    try {
      Invoke-WebRequest $url -TimeoutSec 3 -UseBasicParsing | Out-Null
      Write-Host "$name is up." -ForegroundColor Green
      return $true
    } catch { Start-Sleep -Seconds 2 }
  }
  Write-Host "$name did not start in time." -ForegroundColor Red
  return $false
}

function Exit-WithMessage([string]$Text) {
  # a step failed: show why and keep the window open, exit code 1
  Write-Host $Text -ForegroundColor Red
  Write-JarvisLog "start stopped: $Text"   # so a failed start can be read in logs\scripts.log afterwards
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

function Get-DefaultBrowser {
  # the program of the default browser, or $null
  try {
    $progId = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction Stop).ProgId
    $open = (Get-ItemProperty "Registry::HKEY_CLASSES_ROOT\$progId\shell\open\command" -ErrorAction Stop).'(default)'
    if ($open -match '^"([^"]+\.exe)"' -or $open -match '^(\S+\.exe)') { return $Matches[1] }
  } catch { Write-JarvisLog "default browser not found, the pages are opened one by one: $($_.Exception.Message)" }
  return $null
}

function Open-HudPage([string[]]$Page) {
  # Opens the two pages of the HUD, true when it worked. Both in ONE browser start: two quick "open this address" calls lose the second page
  # while the browser is still starting.
  $browser = Get-DefaultBrowser
  $opened = $false
  if ($browser -and (Test-Path $browser)) {
    try { Start-Process $browser -ArgumentList $Page -ErrorAction Stop; $opened = $true } catch { Write-JarvisLog "browser start failed ($browser): $($_.Exception.Message)" }
  }
  if (-not $opened) {
    try {
      Start-Process $Page[0] -ErrorAction Stop
      Start-Sleep -Seconds 5
      Start-Process $Page[1] -ErrorAction Stop
      $opened = $true
    } catch { Write-JarvisLog "default browser start failed: $($_.Exception.Message)" }
  }
  # always noted, so a missing browser can be looked up in logs\scripts.log afterwards
  if (-not $browser) { $browser = '(registry gave none)' }
  Write-JarvisLog "browser: path=$browser opened=$opened"
  return $opened
}
# ---------- the language model ----------
function Resolve-CloudModelOrExit {
  # the model name at the AI provider; ends the start when there is none
  $name = Get-SavedModel
  if (-not $name) { Exit-WithMessage "No model name was saved for your AI provider. Run the Jarvis installer again and type the model name on the provider page." }
  if (-not (Test-ModelId $name)) { Exit-WithMessage "The saved provider model name has unexpected characters, refusing to use it: $name" }
  return $name
}

function Open-LmStudio([string]$Lms) {
  # shows the LM Studio window and makes sure its server answers; ends the start when it does not
  Write-Host "Checking LM Studio..." -ForegroundColor Cyan
  $app = Get-LmStudioApp
  if ($app) {
    Write-Host "Opening LM Studio: $app"
    # an LM Studio that was started hidden (tray only) is closed first, otherwise starting it again shows no window
    # (not while the installer's model download runs inside it: closing LM Studio would stop that download)
    $running = @(Get-Process -Name 'LM Studio' -ErrorAction SilentlyContinue)
    if ($running.Count -and -not (Test-LmStudioWindow) -and -not (Test-ModelDownloadActive)) { $running | Stop-Process -Force; Start-Sleep -Seconds 3 }
    Show-LmStudioWindow -App $app -WaitSeconds 5
    # still no window (LM Studio sometimes starts in the tray when the launcher itself is minimized): a second start shows it
    if (-not (Test-LmStudioWindow)) { Show-LmStudioWindow -App $app -WaitSeconds 3 }
  } else { Write-Host "The LM Studio app was not found (only its hidden server can start). Run the Jarvis installer again to install LM Studio." -ForegroundColor Yellow }
  $url = "http://localhost:$JarvisLmStudioPort/v1/models"
  try { Invoke-WebRequest $url -TimeoutSec 3 -UseBasicParsing | Out-Null }
  catch {
    if (-not $Lms) { Exit-WithMessage "LM Studio's command line tool 'lms' was not found. Open LM Studio once, run: lms bootstrap, then start Jarvis again." }
    Write-Host "LM Studio server is not running - starting it..." -ForegroundColor Yellow
    & $Lms server start
  }
  if (-not (Wait-For -Url $url -Name 'LM Studio')) { Exit-WithMessage "LM Studio did not answer on port $JarvisLmStudioPort." }
}

function Get-ModelReload([pscustomobject]$Loaded, [switch]$CudaRuntimeChanged, [switch]$KeepContext) {
  # Why the loaded model (from Get-LoadedModel) has to be loaded again, and with which context size; nothing when it can stay as it is.
  $now = [int]$Loaded.loaded_context_length   # 0 = LM Studio did not say
  $context = Get-SavedContext $Loaded.id
  if ($KeepContext -and $now) { $context = $now }
  # a loaded model keeps running on the old engine until it is loaded again
  if ($CudaRuntimeChanged) { $reason = "Reloading $($Loaded.id) on the new engine..." }
  elseif ($now -and $now -ne $context) { $reason = "Model $($Loaded.id) is loaded with context $now, saved context is $context - reloading..." }
  else { return }
  return [pscustomobject]@{ Context = $context; Reason = $reason }
}

function Get-FirstModelId {
  # the model to try first: the one chosen in the installer or the HUD, else the default size
  $saved = Get-SavedModel
  if (Test-ModelId $saved) { return $saved }
  return ($JarvisModelTiers | Select-Object -Last 1).Id
}

function Import-FirstWorkingModel([string]$Lms) {
  # Loads the chosen model, else every other language model in LM Studio, until one really loads (some models cannot load on some PCs).
  # Returns nothing, so that 'lms' can show its progress bar (see Import-LanguageModel).
  $first = Get-FirstModelId
  $others = @(Get-DownloadedModelOrNone $Lms | ForEach-Object { $_.modelKey } | Where-Object { $_ -ne $first -and (Test-ModelId $_) })
  foreach ($id in @($first) + $others) {
    $context = Get-SavedContext $id
    Write-Host "No model loaded - loading $id with context $context..." -ForegroundColor Yellow
    Import-LanguageModel -Lms $Lms -Model $id -Context $context
    if (Test-ModelLoaded $id) { return }
    Write-Host "Could not load $id - trying the next model..." -ForegroundColor Yellow
  }
}

function Import-StartModel([string]$Lms, [switch]$CudaRuntimeChanged, [switch]$KeepContext) {
  # Makes sure one language model is in memory, with the context size saved by the HUD. Resolve-StartModelOrExit tells afterwards which one it is.
  $loaded = Get-LoadedModel | Select-Object -First 1
  if ($loaded) {
    if (-not (Test-ModelId $loaded.id)) { Exit-WithMessage "The loaded model's name has unexpected characters, refusing to use it: $($loaded.id)" }
    $reload = $null
    if ($Lms) { $reload = Get-ModelReload -Loaded $loaded -CudaRuntimeChanged:$CudaRuntimeChanged -KeepContext:$KeepContext }
    if (-not $reload) { Write-Host "Model already loaded: $($loaded.id) (context $($loaded.loaded_context_length))" -ForegroundColor Green; return }
    Write-Host $reload.Reason -ForegroundColor Yellow
    Import-LanguageModel -Lms $Lms -Model $loaded.id -Context $reload.Context -UnloadOthers
    if (Test-ModelLoaded $loaded.id) { return }
    Write-Host "$($loaded.id) could not be loaded again (context $($reload.Context)). Trying your saved model, then the others." -ForegroundColor Yellow
    Write-JarvisLog "start: reload of $($loaded.id) with context $($reload.Context) failed"
  }
  if (-not $Lms) { Exit-WithMessage "No model is loaded and LM Studio's command line tool 'lms' was not found. Load a model in LM Studio, then start Jarvis again." }
  Import-FirstWorkingModel $Lms
}

function Resolve-StartModelOrExit {
  # The id of the model to start with: the one in memory, else the one the installer is still downloading. Ends the start when there is neither.
  $id = (Get-LoadedModel | Select-Object -First 1).id
  if (Test-ModelId $id) { return $id }
  if (-not (Test-ModelDownloadActive)) { Exit-WithMessage "No language model could be loaded. Open LM Studio, download a model that runs on your PC, then start Jarvis again." }
  # start everything anyway; the download loads the model when it is done
  $download = Get-ModelDownloadState
  Write-Host "The language model is still downloading ($($download.Text)). Jarvis starts now; chat answers work as soon as the download has finished (watch it in LM Studio)." -ForegroundColor Yellow
  if (Test-ModelId $download.Target) { return $download.Target }
  return (Get-FirstModelId)
}

function Invoke-EarlyWarmup([string]$Model) {
  # One short question straight to LM Studio, in the background. The job is never read: when the question fails, the first answer is just slower.
  $url = "http://localhost:$JarvisLmStudioPort/v1/chat/completions"
  Start-Job -ScriptBlock {
    $b = @{ model = $using:Model; max_tokens = 1; messages = @(@{ role = 'user'; content = 'Hi' }) } | ConvertTo-Json -Depth 5
    Invoke-RestMethod -Method Post -Uri $using:url -Body $b -ContentType 'application/json' -TimeoutSec 300 | Out-Null
  } | Out-Null
}

# ---------- the terminal windows ----------
function Test-SpeechModelMissing {
  # true when the server tab still has to download the Whisper size of the settings file
  $size = Get-SpeechValue (Get-Content $JarvisConfigFile -Raw -ErrorAction Stop) 'model'
  if ($size -notmatch '^[A-Za-z0-9._-]+$') { return $false }
  return (-not (Test-Path (Join-Path $JarvisConfigDir "whisper\$size\model.bin")))
}

function Show-ServerTab {
  Import-JarvisWindowApi
  Start-Sleep -Seconds 2
  $window = [JarvisWin.User32]::FindWindow('CASCADIA_HOSTING_WINDOW_CLASS', "Jarvis Server $JarvisServerPort")
  if ($window -ne [IntPtr]::Zero) { [void][JarvisWin.User32]::ShowWindow($window, 9) }   # 9 = restore and show
}

function Hide-JarvisTerminal {
  # minimises the terminal windows and remembers them, so Stop Jarvis can close them even when their title has changed
  Import-JarvisWindowApi
  Start-Sleep -Seconds 3
  $handles = @()
  foreach ($i in 1..10) {
    foreach ($title in 'Jarvis Services', "Jarvis Server $JarvisServerPort") {
      $window = [JarvisWin.User32]::FindWindow('CASCADIA_HOSTING_WINDOW_CLASS', $title)
      if ($window -ne [IntPtr]::Zero) { [void][JarvisWin.User32]::ShowWindow($window, 6); $handles += [string]$window.ToInt64() }   # 6 = minimise
    }
    if ($handles.Count) { break }
    Start-Sleep -Seconds 1
  }
  try { [System.IO.File]::WriteAllLines((Join-Path $JarvisConfigDir 'terminal-hwnd.txt'), [string[]]@($handles | Select-Object -Unique)) } catch { Write-JarvisLog "terminal window list not saved: $($_.Exception.Message)" }
}

# ========== the start itself ==========
Write-JarvisLog 'start: Jarvis start began'
# --- Step A: the Services tab (HUD web server 5173 ...) and the browser come FIRST, before LM Studio and the model.
# On a slow PC (processor only) LM Studio and the model load take minutes, the first start of the server up to 15. The HUD's own boot screen waits for the server.
$env:OPENJARVIS_NO_UPDATE_CHECK = '1'   # no "new version available" banner in the server window: Jarvis is updated through the installer, not pip
$env:PYTHONWARNINGS = 'ignore'; $env:HF_HUB_VERBOSITY = 'error'   # keeps harmless library warnings out of the terminal windows (inherited by the tabs; no semicolons in the wt command, wt would split it)
# Optional fan monitor: only runs if tools\setup-fan-monitor.ps1 was used (starts LibreHardwareMonitor hidden, stays up until Stop Jarvis is used).
# Stopped first, because an old watcher would ignore the start.
Stop-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue
# one tab "Jarvis Services" runs the helper (8765), the HUD web server (5173), the wake word (8766, if set up) and the backup watcher (if present); see tools\services.ps1
Start-Process wt -WindowStyle Minimized -ArgumentList "-w jarvis new-tab -d `"$Repo`" --title `"Jarvis Services`" --suppressApplicationTitle powershell -NoProfile -NoExit -ExecutionPolicy Bypass -File `"$Repo\tools\services.ps1`""
# wait for the HUD web server, then open the browser
$hud = "http://localhost:$JarvisHudPort/"
if (-not (Wait-For -Url $hud -Name 'Frontend' -TimeoutSec 300)) { Exit-WithMessage "The HUD web server did not start. Look at %USERPROFILE%\.openjarvis\logs\vite-$JarvisHudPort.err.log." }
if (-not (Open-HudPage $hud, "${hud}hud.html")) { Write-Host "Could not open the browser. Open ${hud}hud.html yourself." -ForegroundColor Yellow }

# --- Steps 1 and 2: LM Studio with one loaded model. Where the AI runs was written by install-jarvis.ps1: "lmstudio" (on this PC) or
# "cloud" (an AI provider over the internet, with your API key in a user environment variable), then LM Studio is not touched at all.
$lms = Get-LmsCommand
$useCloud = Test-CloudEngine
$engine = if ($useCloud) { 'cloud' } else { 'lmstudio' }
if ($useCloud) {
  $model = Resolve-CloudModelOrExit
  Write-Host "The AI runs at your provider, model $model. LM Studio is not started." -ForegroundColor Cyan
} else {
  Open-LmStudio $lms
  $cudaRuntimeChanged = Use-NewestCudaEngine $lms   # LM Studio's engine updates can leave an older one selected
  Import-StartModel -Lms $lms -CudaRuntimeChanged:$cudaRuntimeChanged -KeepContext:$KeepContext
  $model = Resolve-StartModelOrExit
  Invoke-EarlyWarmup $model
}

# --- Step 3: the Jarvis server in its own terminal tab (the Services tab and the browser started at the beginning, Step A)
Write-JarvisLog "start: server tab, model $model"
Start-Process wt -ArgumentList "-w jarvis new-tab -d `"$Repo`" --title `"Jarvis Server $JarvisServerPort`" --suppressApplicationTitle powershell -NoProfile -NoExit -ExecutionPolicy Bypass -File `"$Repo\tools\serve-tab.ps1`" -Model $model -Engine $engine -Port $JarvisServerPort"
# --- Step 4a: the speech model is missing = the server tab is downloading it with a progress bar. Bring that tab to the front
# (the browser just took the focus), so nobody thinks the server froze. Costs nothing when the model is already there.
try { if (Test-SpeechModelMissing) { Show-ServerTab } } catch { Write-JarvisLog "speech model check failed: $($_.Exception.Message)" }

# --- Step 4b: the Jarvis server. The HUD is already on screen; the first start after an install can take many minutes.
if (-not (Wait-For -Url "http://127.0.0.1:$JarvisServerPort/health" -Name 'Jarvis' -TimeoutSec 900)) {
  Write-Host "The Jarvis server is still starting (first start can be slow). The HUD is already open; watch the 'Jarvis Server' terminal tab." -ForegroundColor Yellow
  Write-JarvisLog "server health not answered within 15 minutes, HUD was already open"
}

# --- Step 4c: check the engine once more: LM Studio installs engine updates shortly after it opens (the loaded model is left alone, this is for the next load)
if (-not $useCloud) { Use-NewestCudaEngine $lms | Out-Null }

# --- Step 5: the terminal windows go out of the way
Hide-JarvisTerminal
Write-Host "All done." -ForegroundColor Green
# --- Step 6: warm-up (first request is slow): runs hidden in the background, so this window can close right away
Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$Repo\tools\warmup.ps1`" -Model `"$model`""
Start-Sleep -Seconds 2
exit 0
