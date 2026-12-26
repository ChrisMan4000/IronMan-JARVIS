# Downloads, tests and loads the language model IN THE BACKGROUND, so the installer can finish and Jarvis can be started meanwhile.
# Started by install-jarvis.ps1 (hidden, not as a child of it). Progress is written to %USERPROFILE%\.openjarvis\model-download.txt
# (format: Write-ModelDownloadState in jarvis-models.ps1).
# Order: the model found online (-OnlineModel, tested for tool calls), then the size chosen in the wizard (-ModelTier).
# Exit codes: 0 = the model is loaded or ready for the next start, 1 = failed (the state file says why).
param(
  [Parameter(Mandatory = $true)][string]$Lms,
  [string]$OnlineModel = '',   # Hugging Face repo, e.g. lmstudio-community/Qwen3.5-4B-GGUF
  [ValidateRange(0, 3)][int]$ModelTier = 0,   # see $JarvisModelTiers in jarvis-common.ps1, 0 = none
  [string]$InterimId = ''      # a model that was loaded by the installer meanwhile: it is only replaced when Jarvis is not running
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'jarvis-models.ps1')

New-Item -ItemType Directory -Force $JarvisConfigDir | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$tier = $JarvisModelTiers | Where-Object { $_.Tier -eq $ModelTier } | Select-Object -First 1
$target = if ($OnlineModel) { $OnlineModel } else { $tier.Id }
$onStep = { param($State, $Text) Write-ModelDownloadState -State $State -Text $Text -Target $target }
Write-ModelDownloadState -State 'downloading' -Text 'starting' -Target $target

$key = $null
if (Test-RepoId $OnlineModel) { $key = Install-OnlineModel -Lms $Lms -RepoId $OnlineModel -OnStep $onStep }
if (-not $key -and $tier) {
  $target = $tier.Id
  $key = Install-TierModel -Lms $Lms -Tier $tier -OnStep $onStep
}
if (-not $key -or -not (Test-ModelId $key)) {
  Write-ModelDownloadState -State 'failed' -Text 'the download did not finish; open LM Studio, download a model there, or run the installer again' -Target $target
  exit 1
}

# load it (a running Jarvis server keeps its model: the new one is only remembered for the next start)
try { [System.IO.File]::WriteAllText($JarvisModelFile, $key, $JarvisUtf8) }
catch {
  Write-JarvisLog "$JarvisModelFile not writable: $($_.Exception.Message)"
  Write-ModelDownloadState -State 'failed' -Text "$key is downloaded but could not be saved as the model of Jarvis; choose it in the HUD" -Target $target
  exit 1
}
$serverUp = [bool](Get-NetTCPConnection -LocalPort $JarvisServerPort -State Listen -ErrorAction SilentlyContinue)
if ($InterimId -and $serverUp) {
  Write-ModelDownloadState -State 'done' -Text "$key is ready (Jarvis is running with $InterimId; it switches at the next start)" -Target $target
  exit 0
}
Write-ModelDownloadState -State 'loading' -Text "loading $key into memory" -Target $target
Import-LanguageModel -Lms $Lms -Model $key -UnloadOthers:([bool]$InterimId) 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-ModelDownloadState -State 'failed' -Text "$key is downloaded but could not be loaded (code $LASTEXITCODE)" -Target $target
  exit 1
}
Write-ModelDownloadState -State 'done' -Text "$key is loaded" -Target $target
exit 0
