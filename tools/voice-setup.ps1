# Voice setup for IronMan J.A.R.V.I.S.: picks the Whisper size (speech recognition) and the voice (Kokoro or Chatterbox),
# downloads and TESTS them, and only then writes them into %USERPROFILE%\.openjarvis\config.toml ([speech] section).
# Called by install-jarvis.ps1 (voice step) and by the private restore-jarvis.ps1. Run it again any time to change the choice:
#   powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask
# Never run 'uv sync' or a plain 'uv run' afterwards: they remove the hand-added GPU packages (use 'uv run --no-sync').
# Honest note: written from the working setup of the author's PC (RTX 5090), NOT yet tested on other PCs. Each part is tested
# after the install and the script falls back to the lighter choice (processor / Kokoro) when a test fails.
param(
  [string]$Repo = '',
  [string]$Whisper = '',        # tiny | base | small | medium | large-v3 (empty = recommendation)
  [string]$Tts = '',            # kokoro | chatterbox (= Multilingual V3) | chatterbox-v2 | chatterbox-turbo (English only) | live (Qwen live voice only: no server voice) (empty = kokoro, or asks with -Ask)
  [string]$VoiceClip = '',      # optional .wav/.mp3/.flac of YOUR OWN voice for Chatterbox
  [double]$LlmGB = -1,          # size of the language model sharing the graphics card (-1 = guess)
  [switch]$Ask,                 # ask the questions in the console
  [string]$StatusFile = '',     # the Windows installer reads progress lines from this file ...
  [int]$StatusStep = 0          # ... shown as this step number (the caller's numbering; 0 = no progress lines)
)
$ErrorActionPreference = 'Continue'
if (-not $Repo) { $Repo = Split-Path -Parent $PSScriptRoot }
$Cfg = Join-Path $env:USERPROFILE '.openjarvis'
$cfgFile = Join-Path $Cfg 'config.toml'
$Utf8 = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
$wizardStatus = $null; if ($StatusFile -and $StatusStep -gt 0) { $wizardStatus = @{ File = $StatusFile; Step = $StatusStep } }

function Write-VoiceStep([string]$Text) {
  # progress line for the console and, when the installer wizard runs this, for its progress bar
  Write-Host $Text -ForegroundColor Cyan
  if ($wizardStatus) { Write-WizardLine $wizardStatus.File ('STEP {0}|{1}' -f $wizardStatus.Step, $Text) }
}
# runs a small Python test inside the project environment; returns everything it printed (check it for the OK marker)
# -Live: every line is shown while it runs (long steps such as the first Chatterbox load must not look frozen)
function Invoke-ProjectPython([string]$code, [string[]]$pyArgs, [switch]$Live) {
  $f = Join-Path $env:TEMP ('jarvis-voice-' + [guid]::NewGuid().ToString('N') + '.py')
  [System.IO.File]::WriteAllText($f, $code, $Utf8)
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
# version of an installed Python package in the project environment ('' = not installed)
function Get-ProjectPackageVersion([string]$Name) {
  Push-Location $Repo
  try { $v = & uv run --no-sync python -c "import importlib.metadata as m; print(m.version('$Name'))" 2>$null } catch { $v = '' } finally { Pop-Location }
  return ("$v").Trim()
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
  if ($Tts -and $Tts -ne 'live' -and ($JarvisVoiceBackends -notcontains $Tts)) { Write-Host "  Unknown voice '$Tts', using the recommendation." -ForegroundColor Yellow; $Tts = '' }

  # ---------- 2. choices ----------
  if ($Ask -and -not $Whisper) {
    Write-Host ""
    Write-Host "Speech recognition (Whisper through faster-whisper). Read more:" -ForegroundColor Cyan
    Write-Host "  https://github.com/SYSTRAN/faster-whisper"
    Write-Host "  https://github.com/openai/whisper#available-models-and-languages"
    $defaultIdx = 1
    for ($i = 0; $i -lt $JarvisWhisperOptions.Count; $i++) {
      $o = $JarvisWhisperOptions[$i]; $mark = ''
      if ($o.Id -eq $advice.Whisper) { $mark = '   <-- recommended for your PC'; $defaultIdx = $i + 1 }
      Write-Host ("   {0}) {1,-9} download about {2} GB, about {3} GB graphics memory - {4}{5}" -f ($i + 1), $o.Id, $o.Download, $o.Vram, $o.Note, $mark)
    }
    $n = (Read-Host "  Which size? (1-$($JarvisWhisperOptions.Count), Enter = $defaultIdx)").Trim()
    if ($n -eq '') { $n = "$defaultIdx" }
    if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $JarvisWhisperOptions.Count) { $Whisper = $JarvisWhisperOptions[[int]$n - 1].Id }
  }
  if (-not $Whisper) { $Whisper = $advice.Whisper }

  if ($Ask -and -not $Tts) {
    Write-Host ""
    Write-Host "Voice for the answers. Read more:" -ForegroundColor Cyan
    Write-Host "  Kokoro      https://huggingface.co/hexgrad/Kokoro-82M   (one size only, 82 million parameters, runs on any PC, about 0.3 GB)"
    Write-Host "  Chatterbox  https://github.com/resemble-ai/chatterbox  (more natural, can copy a voice from a short clip of YOUR OWN voice, 5 extra voices; needs an NVIDIA GPU, 3-4 GB graphics memory and up to 10 GB of disk space)"
    $opts = @(
      @{ Id = 'kokoro'; Text = 'Kokoro' },
      @{ Id = 'chatterbox'; Text = 'Chatterbox Multilingual V3   (newest, 23 languages, about 4 GB graphics memory)' },
      @{ Id = 'chatterbox-v2'; Text = 'Chatterbox Multilingual V2   (older weights, 23 languages, about 4 GB graphics memory)' },
      @{ Id = 'chatterbox-turbo'; Text = 'Chatterbox Turbo   (English only, lighter and faster, about 3 GB graphics memory)' },
      @{ Id = 'live'; Text = 'Qwen live voice only   (you can talk over it; installed in a later step, about 16 GB; no Chatterbox, no Kokoro)' }
    )
    $defT = '1'
    for ($i = 0; $i -lt $opts.Count; $i++) {
      $mk = ''; if ($advice.Tts -eq $opts[$i].Id) { $mk = '   <-- recommended for your PC'; $defT = "$($i + 1)" }
      if ($i -gt 0 -and -not $hw.Nvidia) { Write-Host ("   {0}) {1}   (not possible: no NVIDIA GPU found)" -f ($i + 1), $opts[$i].Text) -ForegroundColor DarkGray }
      else { Write-Host ("   {0}) {1}{2}" -f ($i + 1), $opts[$i].Text, $mk) }
    }
    $n = (Read-Host "  Which voice? (1-$($opts.Count), Enter = $defT)").Trim()
    if ($n -eq '') { $n = $defT }
    if ($n -match '^[1-5]$') { $Tts = $opts[[int]$n - 1].Id } else { $Tts = 'kokoro' }
    if ($Tts -like 'chatterbox*' -and -not $VoiceClip) {
      $VoiceClip = (Read-Host "  Optional: path of a .wav/.mp3/.flac clip of YOUR OWN voice (10-20 s, clear). Enter = the built-in voice").Trim().Trim('"')
    }
  }
  if (-not $Tts) { $Tts = 'kokoro' }
  if ($Tts -eq 'live' -and -not $hw.Nvidia) { Write-Host "  The live voice needs an NVIDIA GPU. Using Kokoro instead." -ForegroundColor Yellow; $Tts = 'kokoro' }
  if ($Tts -like 'chatterbox*' -and -not $hw.Nvidia) { Write-Host "  Chatterbox needs an NVIDIA GPU. Using Kokoro instead." -ForegroundColor Yellow; $Tts = 'kokoro' }
  # Chatterbox model: v3 (Multilingual V3, plain 'chatterbox'), v2 or turbo; saved for the HUD in hud-settings.json (tts_model)
  $cbModel = 'v3'; if ($Tts -eq 'chatterbox-v2') { $cbModel = 'v2' } elseif ($Tts -eq 'chatterbox-turbo') { $cbModel = 'turbo' }

  $device = $advice.Device; $compute = $advice.Compute
  Write-Host ""
  Write-Host ("  Chosen: Whisper {0} on the {1}, voice {2}" -f $Whisper, $(if ($device -eq 'cuda') { 'graphics card' } else { 'processor' }), $Tts) -ForegroundColor Green

  # ---------- 3. install and test ----------
  if ($device -eq 'cuda' -or $Tts -like 'chatterbox*') {
    Write-VoiceStep "Voice: installing the NVIDIA GPU libraries (a few hundred MB)"
    uv pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*" "av>=15,<17"
    if ($LASTEXITCODE -ne 0) { Write-Host "  The NVIDIA libraries could not be installed. The tests below show what still works." -ForegroundColor Yellow; Write-JarvisLog "voice: NVIDIA libraries install failed (code $LASTEXITCODE)" }
  }
  # 2026-12-07: download first, NOT captured, so the progress bar is visible (Invoke-ProjectPython hides all output; the Surface test looked frozen)
  Write-VoiceStep "Voice: downloading speech recognition (Whisper $Whisper), watch the bar"
  & uv run --no-sync python (Join-Path $PSScriptRoot 'whisper_fetch.py') $Whisper
  Write-VoiceStep "Voice: testing speech recognition (Whisper $Whisper)"
  $res = Invoke-ProjectPython $pyWhisper @($Whisper, $device, $compute)
  if (($res -notmatch 'WHISPER_OK') -and $device -eq 'cuda') {
    Write-Host "  Speech recognition on the graphics card did not work. Trying the processor (slower)." -ForegroundColor Yellow
    $device = 'cpu'; $compute = 'int8'
    if (@('medium', 'large-v3') -contains $Whisper) { $Whisper = 'small'; Write-Host "  Using the smaller size 'small' on the processor." -ForegroundColor Yellow }
    $res = Invoke-ProjectPython $pyWhisper @($Whisper, $device, $compute)
  }
  if ($res -notmatch 'WHISPER_OK') {
    # seen on a Snapdragon Surface (2026-11-02/07): "Unable to open file 'model.bin'" = a half-finished download in the Hugging Face cache.
    # Delete that model's cache folder and download again with the Xet transfer switched off (plain HTTPS), then test once more.
    Write-Host "  Speech recognition test failed - downloading the model again in the plain way..." -ForegroundColor Yellow
    Get-ChildItem (Join-Path $env:USERPROFILE '.cache\huggingface\hub') -Directory -Filter "models--Systran--faster-whisper-$Whisper" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    $env:HF_HUB_DISABLE_XET = '1'
    $res = Invoke-ProjectPython $pyWhisper @($Whisper, $device, $compute)
    Remove-Item Env:\HF_HUB_DISABLE_XET -ErrorAction SilentlyContinue
  }
  if ($res -notmatch 'WHISPER_OK') { Write-Host "  The speech recognition test failed (internet?). The setting is saved anyway; Jarvis tries again on first use." -ForegroundColor Yellow }

  # 2026-12-17: ONE voice only, no backup: Kokoro is downloaded only when it is the choice (or Chatterbox failed below);
  # 'live' = the Qwen live voice (installed later by install-jarvis.ps1) and no server voice at all
  function Get-KokoroVoice {
    Write-VoiceStep "Voice: downloading the Kokoro voice (about 0.3 GB)"
    uv run --no-sync python -c "from huggingface_hub import snapshot_download; snapshot_download('hexgrad/Kokoro-82M'); print('voice model ready')"
    if ($LASTEXITCODE -ne 0) { Write-Host "  Kokoro download failed. The first spoken answer will try again." -ForegroundColor Yellow }
  }
  if ($Tts -eq 'kokoro') { Get-KokoroVoice }
  if ($Tts -eq 'live') { Write-Host "  Voice: the Qwen live voice only (installed in a later step), no other voice." -ForegroundColor Green }

  $voiceId = ''
  if ($Tts -like 'chatterbox*') {
    # 2026-12-17: a rerun must not install Chatterbox again: its pins (torch 2.6.0, transformers 5.2.0, starlette 0.52) would
    # replace newer packages every time. Installed already = skipped; the load test below still checks that it works.
    $cbVer = Get-ProjectPackageVersion 'chatterbox-tts'
    if ($cbVer) { Write-Host "  Chatterbox $cbVer is already installed, skipped." -ForegroundColor Green }
    else {
      Write-VoiceStep "Voice: installing Chatterbox (several GB, this takes a long time)"
      uv pip install "chatterbox-tts==0.1.7"   # the version tested on the author's PC (it pins torch 2.6.0 and transformers 5.2.0; torch is upgraded right after)
      uv pip install --upgrade "torch>=2.7" "torchaudio>=2.7" --index-url https://download.pytorch.org/whl/cu128
      if ($LASTEXITCODE -ne 0) { Write-JarvisLog "voice: torch upgrade failed (code $LASTEXITCODE); the Chatterbox test below decides" }
    }
    # a processor-only torch (e.g. put in by an older setup's 'uv sync') cannot run Chatterbox on the graphics card: swap in the CUDA build
    $tv = Get-ProjectPackageVersion 'torch'
    if ($hw.Nvidia -and $tv -and ($tv -notmatch '\+cu')) {
      Write-VoiceStep "Voice: installing the graphics card build of torch (about 3 GB)"
      uv pip install --upgrade "torch>=2.7" "torchaudio>=2.7" --index-url https://download.pytorch.org/whl/cu128
    }
    Write-VoiceStep "Voice: loading Chatterbox once (first time downloads its model, about 3 GB; the lines below show the progress)"
    $res = Invoke-ProjectPython $pyChatterbox @($cbModel) -Live
    if (($res -notmatch 'CHATTERBOX_OK') -and $cbModel -ne 'turbo') {
      # the bigger Multilingual model did not load (memory?): try the lighter Turbo once (English only)
      Write-Host "  Chatterbox Multilingual did not load. Trying the lighter Chatterbox Turbo (English only)..." -ForegroundColor Yellow
      $cbModel = 'turbo'; $Tts = 'chatterbox-turbo'
      $res = Invoke-ProjectPython $pyChatterbox @($cbModel) -Live
    }
    if ($res -match 'CHATTERBOX_OK') {
      # the 5 extra Chatterbox voices (made with Kokoro, Apache-2.0) and their samples for the HUD settings; existing files are kept
      $src = Join-Path $Repo 'tools\voices'
      if (Test-Path $src) {
        $vd = Join-Path $Cfg 'voices'
        Get-ChildItem $src -Recurse -File | ForEach-Object {
          $dest = Join-Path $vd $_.FullName.Substring($src.Length + 1)
          if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null; Copy-Item $_.FullName $dest }
        }
      }
      # model choice for the voice engine and the HUD settings panel (kept with the other HUD settings)
      try {
        $hs = Join-Path $Cfg 'hud-settings.json'; $o = @{}
        if (Test-Path $hs) { $j = [System.IO.File]::ReadAllText($hs, [System.Text.Encoding]::UTF8) | ConvertFrom-Json; foreach ($p in $j.PSObject.Properties) { $o[$p.Name] = $p.Value } }
        $o['tts_model'] = $cbModel
        [System.IO.File]::WriteAllText($hs, ($o | ConvertTo-Json -Compress), $Utf8)
      } catch { Write-JarvisLog "voice: could not write hud-settings.json ($($_.Exception.Message))" }
    }
    if ($res -notmatch 'CHATTERBOX_OK') {
      Write-Host "  Chatterbox did not work on this PC (see the lines above). Using Kokoro instead. You can try again later with: powershell -ExecutionPolicy Bypass -File tools\voice-setup.ps1 -Ask" -ForegroundColor Yellow
      $Tts = 'kokoro'
      Get-KokoroVoice
    } elseif ($VoiceClip) {
      if ((Test-Path -LiteralPath $VoiceClip) -and ($VoiceClip -match '\.(wav|mp3|flac)$')) {
        try {
          $vd = Join-Path $Cfg 'voices'; New-Item -ItemType Directory -Force $vd | Out-Null
          $dest = Join-Path $vd (Split-Path $VoiceClip -Leaf)
          if ((Resolve-Path -LiteralPath $VoiceClip).Path -ne $dest) { Copy-Item -LiteralPath $VoiceClip $dest -Force }
          $voiceId = $dest.Replace('\', '/')
          Write-Host "  Voice clip copied to $dest (only use a voice you have permission to copy)." -ForegroundColor Green
        } catch { Write-Host "  Could not copy the voice clip ($($_.Exception.Message)). Using the built-in voice." -ForegroundColor Yellow }
      } else { Write-Host "  Voice clip not found or not a .wav/.mp3/.flac file. Using the built-in voice." -ForegroundColor Yellow }
    }
  }

  # ---------- 4. write the settings (only after the tests) ----------
  if (Test-Path $cfgFile) {
    if (-not (Test-Path "$cfgFile.before-voice")) { Copy-Item $cfgFile "$cfgFile.before-voice" }
    $c = [System.IO.File]::ReadAllText($cfgFile, [System.Text.Encoding]::UTF8)
    $cur = [regex]::Match((Get-SpeechBlock $c).Groups[1].Value, '(?m)^[ \t]*tts_backend[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
    $c = Merge-SpeechValue -text $c -key 'model' -value $Whisper
    $c = Merge-SpeechValue -text $c -key 'device' -value $device
    $c = Merge-SpeechValue -text $c -key 'compute_type' -value $compute
    $backend = $Tts; if ($Tts -like 'chatterbox*') { $backend = 'chatterbox' } elseif ($Tts -eq 'live') { $backend = 'none' }   # none = the Jarvis server has no voice of its own
    $c = Merge-SpeechValue -text $c -key 'tts_backend' -value $backend
    if ($backend -eq 'chatterbox') { $c = Merge-SpeechValue -text $c -key 'voice_id' -value $voiceId }
    elseif ($backend -eq 'kokoro' -and $cur -ne 'kokoro') { $c = Merge-SpeechValue -text $c -key 'voice_id' -value 'am_adam' }
    [System.IO.File]::WriteAllText($cfgFile, $c, $Utf8)
    Write-Host "  Saved to $cfgFile (backup of the old file: config.toml.before-voice)" -ForegroundColor Green
  } else { Write-Host "  No settings file found at $cfgFile - voice settings not saved." -ForegroundColor Yellow }
  Write-VoiceStep "Voice ready: Whisper $Whisper ($device), voice $Tts"
} finally { Pop-Location }
