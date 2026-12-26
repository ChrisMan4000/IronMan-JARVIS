# Voice setup for IronMan J.A.R.V.I.S.: picks the Whisper size (speech recognition) and the voice (Kokoro or Chatterbox),
# downloads and TESTS them, and only then writes them into %USERPROFILE%\.openjarvis\config.toml ([speech] section).
# Called by install-jarvis.ps1 (voice step) and by the private restore-jarvis.ps1. Run it again any time to change the choice:
#   powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask
# Never run 'uv sync' or a plain 'uv run' afterwards: they remove the hand-added GPU packages (use 'uv run --no-sync').
# Honest note: written from the working setup of the author's PC (RTX 5090), NOT yet tested on other PCs. Each part is tested
# after the install and the script falls back to the lighter choice (processor / Kokoro) when a test fails.
# Exit codes: 0 = the voice is ready (also after a fallback), 1 = a download or test failed or the settings were not saved (the messages say which).
param(
  [string]$Repo = '',
  # the aliases are the names install-jarvis.ps1 has for these two; kept for callers outside this project such as restore-jarvis.ps1
  [Alias('WhisperModel')][string]$Whisper = '',        # tiny | base | small | medium | large-v3 (empty = recommendation)
  [Alias('TtsChoice')][string]$Tts = '',            # kokoro | chatterbox (= Multilingual V3) | chatterbox-v2 | chatterbox-turbo (English only) | live (Qwen live voice only: no server voice) (empty = kokoro, or asks with -Ask)
  [string]$VoiceClip = '',      # optional .wav/.mp3/.flac of YOUR OWN voice for Chatterbox
  [double]$LlmGB = -1,          # size of the language model sharing the graphics card (-1 = guess)
  [switch]$Ask,                 # ask the questions in the console
  [string]$StatusFile = '',     # the Windows installer reads progress lines from this file ...
  [int]$StatusStep = 0          # ... shown as this step number (the caller's numbering; 0 = no progress lines)
)
$ErrorActionPreference = 'Continue'
if (-not $Repo) { $Repo = Split-Path -Parent $PSScriptRoot }
. (Join-Path $PSScriptRoot 'jarvis-settings.ps1')
$projectPython = Join-Path $Repo '.venv\Scripts\python.exe'
$script:complete = $true   # false as soon as a part is missing at the end
$wizardStatus = $null; if ($StatusFile -and $StatusStep -gt 0) { $wizardStatus = @{ File = $StatusFile; Step = $StatusStep } }

function Write-VoiceStep([string]$Text) {
  # progress line for the console and, when the installer wizard runs this, for its progress bar
  Write-Host $Text -ForegroundColor Cyan
  if ($wizardStatus) { Write-WizardLine $wizardStatus.File ('STEP {0}|{1}' -f $wizardStatus.Step, $Text) }
}
function Write-VoiceFailure([string]$Text) {
  # a part that is missing at the end: exit code 1
  $script:complete = $false
  Write-Host "  $Text" -ForegroundColor Yellow
  Write-JarvisLog "voice: $Text"
}
# runs a small Python test inside the project environment; returns everything it printed (check it for the OK marker)
# -Live: every line is shown while it runs (long steps such as the first Chatterbox load must not look frozen)
function Invoke-ProjectPython([string]$code, [string[]]$pyArgs, [switch]$Live) {
  $f = Join-Path $env:TEMP ('jarvis-voice-' + [guid]::NewGuid().ToString('N') + '.py')
  [System.IO.File]::WriteAllText($f, $code, $JarvisUtf8)
  $txt = New-Object System.Collections.Generic.List[string]
  Push-Location $Repo
  try {
    & uv run --no-sync python $f @pyArgs 2>&1 | ForEach-Object {
      $l = "$_"; $txt.Add($l)
      if ($Live -and $l -match '\w' -and $l -notmatch 'FutureWarning|pynvml|deprecat|HF_TOKEN') { Write-Host "    $l" }
    }
  } finally { Pop-Location; Remove-Item $f -ErrorAction SilentlyContinue }
  if (-not $Live) { $txt | Where-Object { $_ -notmatch 'FutureWarning|pynvml' } | Select-Object -Last 6 | ForEach-Object { Write-Host "    $_" } }
  return ($txt -join "`n")
}
function Install-KokoroVoice {
  Write-VoiceStep "Voice: downloading the Kokoro voice (about 0.3 GB)"
  uv run --no-sync python -c "from huggingface_hub import snapshot_download; snapshot_download('hexgrad/Kokoro-82M'); print('voice model ready')"
  if ($LASTEXITCODE -ne 0) { Write-VoiceFailure 'Kokoro download failed. The first spoken answer will try again.' }
}
function Copy-ExtraVoice {
  # the 5 extra Chatterbox voices (made with Kokoro, Apache-2.0) and their samples for the HUD settings; existing files are kept
  $from = Join-Path $Repo 'tools\voices'
  if (-not (Test-Path $from)) { return }
  Get-ChildItem $from -Recurse -File | ForEach-Object {
    $dest = Join-Path $JarvisConfigDir ('voices\' + $_.FullName.Substring($from.Length + 1))
    if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null; Copy-Item $_.FullName $dest }
  }
}
function Copy-VoiceClip([string]$Clip) {
  # Copies the user's own clip to the other voices. Returns its path as the settings file wants it, '' = use the built-in voice.
  if (-not (Test-Path -LiteralPath $Clip) -or $Clip -notmatch '\.(wav|mp3|flac)$') {
    Write-Host "  Voice clip not found or not a .wav/.mp3/.flac file. Using the built-in voice." -ForegroundColor Yellow
    return ''
  }
  try {
    $folder = Join-Path $JarvisConfigDir 'voices'
    New-Item -ItemType Directory -Force $folder | Out-Null
    $dest = Join-Path $folder (Split-Path $Clip -Leaf)
    if ((Resolve-Path -LiteralPath $Clip).Path -ne $dest) { Copy-Item -LiteralPath $Clip $dest -Force -ErrorAction Stop }
    Write-Host "  Voice clip copied to $dest (only use a voice you have permission to copy)." -ForegroundColor Green
    return $dest.Replace('\', '/')
  } catch { Write-Host "  Could not copy the voice clip ($($_.Exception.Message)). Using the built-in voice." -ForegroundColor Yellow }
  return ''
}
$pyWhisper = @'
import sys
import numpy as np
from faster_whisper import WhisperModel
from openjarvis.speech.faster_whisper import add_cuda_dll_dirs, resolve_model_path
add_cuda_dll_dirs()   # else cublas64_12.dll is only found when torch was imported first
m, d, c = sys.argv[1], sys.argv[2], sys.argv[3]
w = WhisperModel(resolve_model_path(m), device=d, compute_type=c)
list(w.transcribe(np.zeros(16000, dtype="float32"), language="en")[0])
print("WHISPER_OK")
'@
$pyChatterbox = @'
import sys
import torch
if not torch.cuda.is_available():
    print("NO_CUDA")
    sys.exit(2)
v = sys.argv[1] if len(sys.argv) > 1 else "v3"
if v == "turbo":
    from chatterbox.tts_turbo import ChatterboxTurboTTS as M
    M.from_pretrained(device="cuda")
else:
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS as M
    M.from_pretrained(device="cuda")
    if v == "v3":  # newer Multilingual V3 weights, swapped in by speech/chatterbox_tts.py
        from huggingface_hub import hf_hub_download
        hf_hub_download("ResembleAI/chatterbox", "t3_mtl23ls_v3.safetensors")
print("CHATTERBOX_OK")
'@


# ---------- the two questions (console only) ----------
function Read-WhisperSize([string]$Recommended) {
  # '' when the answer is not in the list
  Write-Host ""
  Write-Host "Speech recognition (Whisper through faster-whisper). Read more:" -ForegroundColor Cyan
  Write-Host "  https://github.com/SYSTRAN/faster-whisper"
  Write-Host "  https://github.com/openai/whisper#available-models-and-languages"
  $default = 1
  for ($i = 0; $i -lt $JarvisWhisperOptions.Count; $i++) {
    $o = $JarvisWhisperOptions[$i]; $mark = ''
    if ($o.Id -eq $Recommended) { $mark = '   <-- recommended for your PC'; $default = $i + 1 }
    Write-Host ("   {0}) {1,-9} download about {2} GB, about {3} GB graphics memory - {4}{5}" -f ($i + 1), $o.Id, $o.Download, $o.Vram, $o.Note, $mark)
  }
  $answer = Read-Answer "  Which size? (1-$($JarvisWhisperOptions.Count), Enter = $default)"
  if ($answer -eq '') { $answer = "$default" }
  if ($answer -match '^\d+$' -and [int]$answer -ge 1 -and [int]$answer -le $JarvisWhisperOptions.Count) { return $JarvisWhisperOptions[[int]$answer - 1].Id }
  return ''
}
function Read-VoiceChoice([string]$Recommended, [switch]$Nvidia) {
  # Kokoro when the answer is not in the list
  Write-Host ""
  Write-Host "Voice for the answers. Read more:" -ForegroundColor Cyan
  Write-Host "  Kokoro      https://huggingface.co/hexgrad/Kokoro-82M   (one size only, 82 million parameters, runs on any PC, about 0.3 GB)"
  Write-Host "  Chatterbox  https://github.com/resemble-ai/chatterbox  (more natural, can copy a voice from a short clip of YOUR OWN voice, 5 extra voices; needs an NVIDIA GPU, 3-4 GB graphics memory and up to 10 GB of disk space)"
  $options = $JarvisVoiceOptions
  $default = 1
  for ($i = 0; $i -lt $options.Count; $i++) {
    $mark = ''; if ($options[$i].Id -eq $Recommended) { $mark = '   <-- recommended for your PC'; $default = $i + 1 }
    if ($i -gt 0 -and -not $Nvidia) { Write-Host ("   {0}) {1}   (not possible: no NVIDIA GPU found)" -f ($i + 1), $options[$i].Text) -ForegroundColor DarkGray }
    else { Write-Host ("   {0}) {1}{2}" -f ($i + 1), $options[$i].Text, $mark) }
  }
  $answer = Read-Answer "  Which voice? (1-$($options.Count), Enter = $default)"
  if ($answer -eq '') { $answer = "$default" }
  if ($answer -match '^\d+$' -and [int]$answer -ge 1 -and [int]$answer -le $options.Count) { return $options[[int]$answer - 1].Id }
  return 'kokoro'
}

# ---------- install and test ----------
function Install-WorkingWhisper([string]$Size, [string]$Device, [string]$Compute) {
  # Tests this choice, on the graphics card first if chosen, then the processor, then after a fresh download.
  # Returns what the settings file gets (Size, Device, Compute) and Ok: false when no test worked.
  $result = Invoke-ProjectPython $pyWhisper @($Size, $Device, $Compute)
  if ($result -notmatch 'WHISPER_OK' -and $Device -eq 'cuda') {
    Write-Host "  Speech recognition on the graphics card did not work. Trying the processor (slower)." -ForegroundColor Yellow
    Write-JarvisLog "voice: Whisper $Size did not work on the graphics card, trying the processor"
    $Device = 'cpu'; $Compute = 'int8'
    if (@('medium', 'large-v3') -contains $Size) { $Size = 'small'; Write-Host "  Using the smaller size 'small' on the processor." -ForegroundColor Yellow }
    $result = Invoke-ProjectPython $pyWhisper @($Size, $Device, $Compute)
  }
  if ($result -notmatch 'WHISPER_OK') {
    # seen on a Snapdragon Surface (2026-11-02/07): "Unable to open file 'model.bin'" = a half-finished download in the Hugging Face cache.
    # Delete that model's cache folder and download again with the Xet transfer switched off (plain HTTPS), then test once more.
    Write-Host "  Speech recognition test failed - downloading the model again in the plain way..." -ForegroundColor Yellow
    Get-ChildItem (Join-Path $env:USERPROFILE '.cache\huggingface\hub') -Directory -Filter "models--Systran--faster-whisper-$Size" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $JarvisConfigDir "whisper\$Size") -Recurse -Force -ErrorAction SilentlyContinue   # the plain copy the model is loaded from
    $env:HF_HUB_DISABLE_XET = '1'
    $result = Invoke-ProjectPython $pyWhisper @($Size, $Device, $Compute)
    Remove-Item Env:\HF_HUB_DISABLE_XET -ErrorAction SilentlyContinue
  }
  return [pscustomobject]@{ Size = $Size; Device = $Device; Compute = $Compute; Ok = ($result -match 'WHISPER_OK') }
}
function Install-CudaTorch {
  uv pip install --upgrade @JarvisCudaTorchArgs
  if ($LASTEXITCODE -ne 0) { Write-JarvisLog "voice: installing the graphics card build of torch failed (code $LASTEXITCODE); the Chatterbox test decides" }
}
function Install-ChatterboxPackage {
  # A rerun must not install Chatterbox again: its pins (torch 2.6.0, transformers 5.2.0, starlette 0.52) would
  # replace newer packages every time. Installed already = skipped; Install-WorkingChatterbox still checks that it works.
  $installed = Get-VenvPackageVersion -Python $projectPython -Name 'chatterbox-tts'
  if ($installed) { Write-Host "  Chatterbox $installed is already installed, skipped." -ForegroundColor Green }
  else {
    Write-VoiceStep "Voice: installing Chatterbox (several GB, this takes a long time)"
    uv pip install "chatterbox-tts==0.1.7"   # the version tested on the author's PC (it pins torch 2.6.0 and transformers 5.2.0; torch is upgraded right after)
    if ($LASTEXITCODE -ne 0) { Write-JarvisLog "voice: chatterbox-tts install failed (code $LASTEXITCODE); the Chatterbox test decides" }
    else { Install-CudaTorch }
  }
  # a processor-only torch (e.g. put in by an older setup's 'uv sync') cannot run Chatterbox on the graphics card: swap in the CUDA build
  $torch = Get-VenvPackageVersion -Python $projectPython -Name 'torch'
  if ($torch -and ($torch -notmatch '\+cu')) {
    Write-VoiceStep "Voice: installing the graphics card build of torch (about 3 GB)"
    Install-CudaTorch
  }
}
function Install-WorkingChatterbox([string]$Model) {
  # Loads the chosen Chatterbox model (v3, v2 or turbo) once. Returns the model that works, '' when none does.
  Write-VoiceStep "Voice: loading Chatterbox once (first time downloads its model, about 3 GB; the lines below show the progress)"
  if ((Invoke-ProjectPython $pyChatterbox @($Model) -Live) -match 'CHATTERBOX_OK') { return $Model }
  if ($Model -eq 'turbo') { return '' }
  # the bigger Multilingual model did not load (memory?): try the lighter Turbo once (English only)
  Write-Host "  Chatterbox Multilingual did not load. Trying the lighter Chatterbox Turbo (English only)..." -ForegroundColor Yellow
  Write-JarvisLog "voice: Chatterbox $Model did not load, trying Turbo"
  if ((Invoke-ProjectPython $pyChatterbox @('turbo') -Live) -match 'CHATTERBOX_OK') { return 'turbo' }
  return ''
}
function Save-VoiceSetting([pscustomobject]$Speech, [string]$Voice, [string]$VoiceId) {
  # The [speech] section of config.toml. Speech: from Install-WorkingWhisper; VoiceId: the clip for Chatterbox, '' = built-in voice.
  if (-not (Test-Path $JarvisConfigFile)) { Write-VoiceFailure "No settings file found at $JarvisConfigFile - voice settings not saved."; return }
  if (-not (Test-Path "$JarvisConfigFile.before-voice")) { Copy-Item $JarvisConfigFile "$JarvisConfigFile.before-voice" }
  $toml = [System.IO.File]::ReadAllText($JarvisConfigFile, [System.Text.Encoding]::UTF8)
  $oldBackend = Get-SpeechValue $toml 'tts_backend'
  $backend = $Voice; if ($Voice -like 'chatterbox*') { $backend = 'chatterbox' } elseif ($Voice -eq 'live') { $backend = 'none' }   # none = the Jarvis server has no voice of its own
  $values = [ordered]@{ model = $Speech.Size; device = $Speech.Device; compute_type = $Speech.Compute; tts_backend = $backend }
  if ($backend -eq 'chatterbox') { $values['voice_id'] = $VoiceId }
  elseif ($backend -eq 'kokoro' -and $oldBackend -ne 'kokoro') { $values['voice_id'] = 'am_adam' }
  foreach ($key in $values.Keys) { $toml = Merge-SpeechValue -Text $toml -Key $key -Value $values[$key] }
  [System.IO.File]::WriteAllText($JarvisConfigFile, $toml, $JarvisUtf8)
  Write-Host "  Saved to $JarvisConfigFile (backup of the old file: config.toml.before-voice)" -ForegroundColor Green
}

# ========== the setup itself ==========
Push-Location $Repo
try {
  # ---------- 1. look at the PC ----------
  $hw = Get-HardwareInfo
  $advice = Get-VoiceRecommendation $hw $LlmGB
  Write-Host ""
  if ($hw.Nvidia) {
    Write-Host ("  Your PC: NVIDIA GPU with {0} GB, RAM {1} GB. About {2} GB of graphics memory stay free next to the language model." -f $hw.Vram, $hw.Ram, $advice.Free)
  } else {
    Write-Host ("  Your PC: no NVIDIA GPU found, RAM {0} GB. Speech recognition runs on the processor; the Chatterbox voice needs an NVIDIA GPU." -f $hw.Ram)
  }
  if ($Whisper -and ($JarvisWhisperIds -notcontains $Whisper)) { Write-Host "  Unknown Whisper size '$Whisper', using the recommendation." -ForegroundColor Yellow; $Whisper = '' }
  if ($Tts -and ($JarvisVoiceIds -notcontains $Tts)) {
    $instead = if ($Ask) { 'please choose one below' } else { 'using Kokoro' }
    Write-Host "  Unknown voice '$Tts', $instead." -ForegroundColor Yellow; $Tts = ''
  }

  # ---------- 2. choices ----------
  if ($Ask -and -not $Whisper) { $Whisper = Read-WhisperSize $advice.Whisper }
  if (-not $Whisper) { $Whisper = $advice.Whisper }
  if ($Ask -and -not $Tts) {
    $Tts = Read-VoiceChoice -Recommended $advice.Tts -Nvidia:$hw.Nvidia
    if ($Tts -like 'chatterbox*' -and -not $VoiceClip) {
      $VoiceClip = (Read-Answer "  Optional: path of a .wav/.mp3/.flac clip of YOUR OWN voice (10-20 s, clear). Enter = the built-in voice").Trim('"')
    }
  }
  if (-not $Tts) { $Tts = 'kokoro' }
  if ($Tts -eq 'live' -and -not $hw.Nvidia) { Write-Host "  The live voice needs an NVIDIA GPU. Using Kokoro instead." -ForegroundColor Yellow; $Tts = 'kokoro' }
  if ($Tts -like 'chatterbox*' -and -not $hw.Nvidia) { Write-Host "  Chatterbox needs an NVIDIA GPU. Using Kokoro instead." -ForegroundColor Yellow; $Tts = 'kokoro' }
  Write-Host ""
  Write-Host ("  Chosen: Whisper {0} on the {1}, voice {2}" -f $Whisper, $(if ($advice.Device -eq 'cuda') { 'graphics card' } else { 'processor' }), $Tts) -ForegroundColor Green

  # ---------- 3. install and test ----------
  if ($advice.Device -eq 'cuda' -or $Tts -like 'chatterbox*') {
    Write-VoiceStep "Voice: installing the NVIDIA GPU libraries (a few hundred MB)"
    uv pip install @JarvisCudaLibraries "av>=15,<17"
    if ($LASTEXITCODE -ne 0) { Write-Host "  The NVIDIA libraries could not be installed. The tests below show what still works." -ForegroundColor Yellow; Write-JarvisLog "voice: NVIDIA libraries install failed (code $LASTEXITCODE)" }
  }
  # downloaded first and NOT captured, so the progress bar is visible (Invoke-ProjectPython hides all output)
  Write-VoiceStep "Voice: downloading speech recognition (Whisper $Whisper), watch the bar"
  & uv run --no-sync python (Join-Path $PSScriptRoot 'whisper_fetch.py') $Whisper
  Write-VoiceStep "Voice: testing speech recognition (Whisper $Whisper)"
  $speech = Install-WorkingWhisper -Size $Whisper -Device $advice.Device -Compute $advice.Compute
  if (-not $speech.Ok) { Write-VoiceFailure 'The speech recognition test failed (internet?). The setting is saved anyway; Jarvis tries again on first use.' }

  # ONE voice only, no backup: Kokoro is downloaded only when it is the choice (or Chatterbox does not work);
  # 'live' = the Qwen live voice (installed later by install-jarvis.ps1) and no server voice at all
  if ($Tts -eq 'live') { Write-Host "  Voice: the Qwen live voice only (installed in a later step), no other voice." -ForegroundColor Green }
  $voiceId = ''
  if ($Tts -like 'chatterbox*') {
    $wanted = switch ($Tts) { 'chatterbox-v2' { 'v2' } 'chatterbox-turbo' { 'turbo' } default { 'v3' } }
    Install-ChatterboxPackage
    $model = Install-WorkingChatterbox $wanted
    if ($model) {
      if ($model -ne $wanted) { $Tts = "chatterbox-$model" }
      Copy-ExtraVoice
      # model choice for the voice engine and the HUD settings panel (kept with the other HUD settings)
      try { Save-HudSetting @{ tts_model = $model } } catch { Write-JarvisLog "voice: could not write hud-settings.json ($($_.Exception.Message))" }
      if ($VoiceClip) { $voiceId = Copy-VoiceClip $VoiceClip }
    } else {
      Write-Host "  Chatterbox did not work on this PC (see the lines above). Using Kokoro instead. You can try again later with: powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask" -ForegroundColor Yellow
      Write-JarvisLog 'voice: Chatterbox did not work, using Kokoro instead'
      $Tts = 'kokoro'
    }
  }
  if ($Tts -eq 'kokoro') { Install-KokoroVoice }

  # ---------- 4. write the settings (only after the tests) ----------
  Save-VoiceSetting -Speech $speech -Voice $Tts -VoiceId $voiceId
  $summary = "Whisper $($speech.Size) ($($speech.Device)), voice $Tts"
  if ($complete) { Write-VoiceStep "Voice ready: $summary" } else { Write-VoiceStep "Voice not complete yet: $summary" }
} finally { Pop-Location }
if (-not $complete) { exit 1 }
exit 0
