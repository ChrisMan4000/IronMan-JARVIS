# Sets up document search over your own files with the LM Studio plugin Big RAG (https://lmstudio.ai/mindstudio/big-rag):
# the embedding model, the plugin and its two folders. Called by install-jarvis.ps1; run it again by hand to change the folders:
#   powershell -ExecutionPolicy Bypass -File tools\document-search-setup.ps1
# Exit codes: 0 = the folders are saved (messages say what is left to do in LM Studio), 1 = no LM Studio command or folders not saved.
param(
  [string]$DocsDir = '',      # folder with your documents (empty = asked, or the default)
  [string]$IndexDir = '',     # folder for the search index (empty = asked, or the default)
  [switch]$NoAsk,             # the installer wizard already asked: never prompt
  [string]$StatusFile = '',   # the Windows installer reads progress lines from this file ...
  [int]$StatusStep = 0        # ... shown as this step number
)
. (Join-Path $PSScriptRoot 'jarvis-settings.ps1')
$lms = Get-LmsCommand
if (-not $lms) {
  Write-Host "  LM Studio command 'lms' not found. Document search builds its index with the LM Studio plugin Big RAG, so LM Studio is needed for this part even when the AI runs at a provider (your questions are still answered by the provider). Run lms bootstrap, open a NEW PowerShell and run this script again." -ForegroundColor Yellow
  exit 1
}

function Test-EmbeddingModel { return (@(Get-DownloadedModelOrNone -Lms $lms -Type 'embedding' | Where-Object { "$($_.modelKey)" -match 'nomic-embed' }).Count -gt 0) }

function Install-EmbeddingModel {
  # needed by the plugin and by the oracle_search tool (small download); its key in LM Studio is text-embedding-nomic-embed-text-v1.5
  if (Test-EmbeddingModel) { Write-Host "  Embedding model (nomic-embed-text) already in LM Studio, skipped." -ForegroundColor Green; return }
  Write-Host "  Downloading the embedding model (nomic-embed-text, small)..." -ForegroundColor Cyan
  # 'nomic-ai/nomic-embed-text-v1.5' is not an LM Studio Hub name (error "artifact does not exist"): the GGUF repo is tried first.
  # The spinner lines of lms are dropped, only the result lines are shown.
  foreach ($id in 'nomic-ai/nomic-embed-text-v1.5-GGUF', 'nomic-embed-text-v1.5') {
    & $lms get $id --gguf -y 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match '\w' -and $_ -notmatch 'Resolving|Pending|\[\?25' } | Select-Object -Last 3 | ForEach-Object { Write-Host "    $_" }
    if (Test-EmbeddingModel) { return }
  }
  Write-Host "  Embedding model not found after download. Get it later in LM Studio: search for nomic-embed-text-v1.5" -ForegroundColor Yellow
}

function Install-RagPlugin([switch]$NoAsk, [string]$StatusFile, [int]$StatusStep) {
  # first the command line, then the plugin page in LM Studio
  $plugin = Join-Path $env:USERPROFILE '.lmstudio\extensions\plugins\mindstudio\big-rag'
  if (-not (Test-Path $plugin)) {
    Write-Host "  Installing plugin mindstudio/big-rag..." -ForegroundColor Cyan
    & $lms get mindstudio/big-rag -y
    if ($LASTEXITCODE -ne 0) { Write-JarvisLog "lms get mindstudio/big-rag ended with code $LASTEXITCODE" }
    Start-Sleep -Seconds 3
  }
  if (-not (Test-Path $plugin)) {
    Write-Host "  Opening the plugin page in LM Studio..." -ForegroundColor Cyan
    Start-Process "lmstudio://plugin?owner=mindstudio&name=big-rag"
    if ($NoAsk) {
      Write-WizardLine $StatusFile "STEP $StatusStep|Document search: in LM Studio click install for Big RAG (waiting up to 2 minutes)"
      for ($w = 0; $w -lt 60 -and -not (Test-Path $plugin); $w++) { Start-Sleep -Seconds 2 }
    } else { Read-Host "  In LM Studio click the install button for Big RAG, wait until it is done, THEN press Enter here" | Out-Null }
  }
  if (Test-Path $plugin) { Write-Host "  Big RAG plugin found." -ForegroundColor Green }
  else { Write-Host "  Could not confirm the plugin folder (the path may differ). Check LM Studio > Plugins for Big RAG." -ForegroundColor Yellow }
}

function Resolve-RagFolder([string]$Given, [string]$Default, [string]$Question, [string]$Saved, [switch]$NoAsk) {
  # The folder given as parameter, else the answer to the question, else the folder saved by an earlier run, else the default.
  if ($Given) { return $Given }
  if ($Saved) { $Default = $Saved }
  if ($NoAsk) { return $Default }
  $answer = Read-Answer "  $Question (Enter = $Default)"
  if ($answer) { return $answer }
  return $Default
}

function Get-RagSetting([string]$Path) {
  # the plugin's settings file as an ordered table; the defaults when there is none
  $all = [ordered]@{ embeddingModel = 'nomic-ai/nomic-embed-text-v1.5-GGUF'; retrievalLimit = 5; retrievalAffinityThreshold = 0.5 }
  if (-not (Test-Path $Path)) { return $all }
  try {
    $old = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($p in $old.PSObject.Properties) { $all[$p.Name] = $p.Value }
  } catch { Write-JarvisLog "big-rag settings not readable: $($_.Exception.Message)"; Copy-UnreadableFile $Path }
  return $all
}

Install-EmbeddingModel
Install-RagPlugin -NoAsk:$NoAsk -StatusFile $StatusFile -StatusStep $StatusStep
$defaultDocs = $env:JARVIS_DOC_ROOT
if (-not $defaultDocs) { $defaultDocs = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'ORACLE' }
# Jarvis and the plugin's tools read the folders from this file
$settingsFile = Join-Path $env:USERPROFILE '.lmstudio\big-rag-tools-config.json'
$settings = Get-RagSetting $settingsFile
$docs = Resolve-RagFolder -Given $DocsDir -Default $defaultDocs -Question 'Folder with the documents to search' -Saved $settings['documentsDirectory'] -NoAsk:$NoAsk
$index = Resolve-RagFolder -Given $IndexDir -Default 'C:\AI\Big-RAG' -Question 'Folder for the search index' -Saved $settings['vectorStoreDirectory'] -NoAsk:$NoAsk
foreach ($d in $docs, $index) {
  if (Test-Path $d) { continue }
  try { New-Item -ItemType Directory -Path $d -Force -ErrorAction Stop | Out-Null }
  catch { Write-Host "  Could not create the folder $d ($($_.Exception.Message))" -ForegroundColor Yellow; Write-JarvisLog "rag folder not created: $d" }
}
$settings['documentsDirectory'] = $docs; $settings['vectorStoreDirectory'] = $index
try {
  New-Item -ItemType Directory -Force (Split-Path $settingsFile) | Out-Null
  [System.IO.File]::WriteAllText($settingsFile, (($settings | ConvertTo-Json) + "`n"), $JarvisUtf8)
} catch {
  Write-Host "  Could not save the Big RAG folders ($($_.Exception.Message)). Set them in LM Studio (chat > Big RAG plugin)." -ForegroundColor Yellow
  Write-JarvisLog "big-rag config not written: $($_.Exception.Message)"
  exit 1
}
Write-Host "  Big RAG folders saved: documents = $docs ; index = $index" -ForegroundColor Green
Write-Host "  Put your documents in: $docs" -ForegroundColor Green
exit 0
