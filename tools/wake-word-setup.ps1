# Installs the wake word "Hey Jarvis" (openWakeWord, https://github.com/dscripka/openWakeWord): its own Python environment in tools\npu
# and three model files, each checked against its known SHA256 hash. Called by install-jarvis.ps1; run it again by hand any time:
#   powershell -ExecutionPolicy Bypass -File tools\wake-word-setup.ps1
# Exit codes: 0 = ready (also when it was installed already), 1 = something is missing, run it again to retry.
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
$ProgressPreference = 'SilentlyContinue'   # the progress bar of Windows PowerShell 5 makes downloads very slow
$npuDir = Join-Path $PSScriptRoot 'npu'
if (Test-WakeWordReady $npuDir) { Write-Host "Wake word already installed, skipped."; exit 0 }

$python = Join-Path $npuDir '.venv\Scripts\python.exe'
Push-Location $npuDir
if (-not (Test-Path $python)) { uv venv --python 3.12 .venv }
uv pip install --python $python sounddevice openwakeword==0.6.0
$installed = ($LASTEXITCODE -eq 0)
Pop-Location
if (-not $installed) {
  Write-Host "Wake word packages FAILED to install. Wake word will not work (it is optional); run this script again to retry." -ForegroundColor Red
  Write-JarvisLog 'wake word: the Python packages did not install'
  exit 1
}

$models = Join-Path $npuDir '.venv\Lib\site-packages\openwakeword\resources\models'
New-Item -ItemType Directory -Force $models | Out-Null
$source = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/'
$hashes = @{
  'embedding_model.onnx' = '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f'
  'melspectrogram.onnx'  = 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f'
  'hey_jarvis_v0.1.onnx' = '94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb'
}
$complete = $true
foreach ($name in $hashes.Keys) {
  $file = Join-Path $models $name
  try {
    Invoke-WebRequest ($source + $name) -OutFile $file -UseBasicParsing
    if ((Get-FileHash $file -Algorithm SHA256).Hash -eq $hashes[$name]) { Write-Host "downloaded and verified $name" }
    else { $complete = $false; Remove-Item $file; Write-Host "HASH MISMATCH for $name - file deleted" -ForegroundColor Red; Write-JarvisLog "wake word: $name has the wrong hash, deleted" }
  } catch { $complete = $false; Write-Host "FAILED to download $name ($($_.Exception.Message))" -ForegroundColor Red; Write-JarvisLog "wake word: $name not downloaded: $($_.Exception.Message)" }
}
if (-not $complete) { exit 1 }
# only written when the packages AND the model files are complete, so a failed attempt is retried (Test-WakeWordReady)
[System.IO.File]::WriteAllText((Join-Path $npuDir '.venv\jarvis-wake-ready.txt'), 'wake word packages and models complete', $JarvisUtf8)
exit 0
