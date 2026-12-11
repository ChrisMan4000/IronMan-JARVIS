# Voice engine for the HUD (ws://127.0.0.1:8767). Normally started by tools\services.ps1 together with Jarvis; run this by hand only to see its log.
# In the HUD: gear > VOICE > ENGINE: QWEN LIVE, then click the ring (or F6).
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
& $py -m jarvis_voice.hud_server
