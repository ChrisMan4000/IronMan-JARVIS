# Optional: use the Jarvis HUD from your phone or another PC in your HOME network (HTTPS + password).
# Run from the project folder in a NORMAL Windows PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\tools\setup-remote-access.ps1
# It: installs mkcert, makes a certificate for this PC, asks for a password, opens port 8443 for the home network only
# (one UAC prompt) and copies the public certificate (jarvis-ca.crt) to your Desktop for the iPhone.
# Run it again any time; finished parts are skipped. Never share key.pem, auth.json or mkcert's rootCA-key.pem.
# Exit code 0 when everything is set up, 1 when a step failed (the message says which).
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')
$Repo = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $JarvisGatewayDir | Out-Null

# 1. this PC's home-network address
$ip = Get-HomeNetworkAddress
if (-not $ip) { Write-Host "No home-network address found. Connect to your Wi-Fi or cable and run this again." -ForegroundColor Red; exit 1 }
Write-Host "This PC's address: $ip"

# 2. mkcert
$mk = (Get-Command mkcert -ErrorAction SilentlyContinue).Source
if (-not $mk) {
  winget install --id FiloSottile.mkcert -e --accept-package-agreements --accept-source-agreements
  Import-SessionPath
  $mk = (Get-Command mkcert -ErrorAction SilentlyContinue).Source
  if (-not $mk) { $mk = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter mkcert.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName }
}
if (-not $mk) { Write-Host "mkcert was not found. Close this window, open a NEW PowerShell and run the script again." -ForegroundColor Yellow; exit 1 }

# 3. certificate
& $mk -install
if ($LASTEXITCODE -ne 0) { Write-Host "mkcert could not install its certificate authority (code $LASTEXITCODE)." -ForegroundColor Red; exit 1 }
if (-not (Test-Path "$JarvisGatewayDir\cert.pem")) {
  & $mk -cert-file "$JarvisGatewayDir\cert.pem" -key-file "$JarvisGatewayDir\key.pem" $ip localhost 127.0.0.1
  if ($LASTEXITCODE -ne 0) { Write-Host "Certificate could not be created." -ForegroundColor Red; exit 1 }
} else { Write-Host "Certificate already exists (delete cert.pem and key.pem in $JarvisGatewayDir to make a new one, e.g. after your PC's address changed)." }

# 4. password (typed in the next lines, never shown)
if (-not (Test-Path "$JarvisGatewayDir\auth.json")) {
  Set-Location $Repo
  uv run --no-sync python tools\gateway.py --set-password
  if ($LASTEXITCODE -ne 0) { Write-Host "The password was not set. Run this script again." -ForegroundColor Red; exit 1 }
} else { Write-Host "Password already set. To change it: uv run --no-sync python tools\gateway.py --set-password" }

# 5. firewall: this port, home network only (needs administrator once)
if (-not (Test-FirewallRule $JarvisGatewayFirewallRule)) {
  $add = "netsh advfirewall firewall add rule name='$JarvisGatewayFirewallRule' dir=in action=allow protocol=TCP localport=$JarvisGatewayPort remoteip=localsubnet profile=private"
  try { Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $add }
  catch { Write-Host "Administrator permission was not given, so port $JarvisGatewayPort stays closed. Run this script again to retry." -ForegroundColor Yellow; exit 1 }
  if (-not (Test-FirewallRule $JarvisGatewayFirewallRule)) { Write-Host "The firewall rule '$JarvisGatewayFirewallRule' was not added. Run this script again, or add it in an administrator PowerShell: $add" -ForegroundColor Yellow; exit 1 }
  Write-Host "Opened port $JarvisGatewayPort for the home network (firewall rule '$JarvisGatewayFirewallRule')."
}

# 6. public certificate for the iPhone (the key file is NOT copied)
$caRoot = (& $mk -CAROOT); $desk = [Environment]::GetFolderPath('Desktop')
if (-not (Test-Path "$caRoot\rootCA.pem")) { Write-Host "The public certificate rootCA.pem was not found in '$caRoot', so there is none for the iPhone. Run this script again." -ForegroundColor Red; exit 1 }
try { Copy-Item "$caRoot\rootCA.pem" "$desk\jarvis-ca.crt" -Force -ErrorAction Stop }
catch { Write-Host "The public certificate could not be copied to your Desktop: $($_.Exception.Message). Run this script again." -ForegroundColor Red; exit 1 }
Write-Host "Copied jarvis-ca.crt to your Desktop (public file)."

Write-Host ""
Write-Host "DONE. Start Jarvis as usual (the gateway starts with it), then open:  https://${ip}:$JarvisGatewayPort/hud.html" -ForegroundColor Green
Write-Host "iPhone: send jarvis-ca.crt to it (AirDrop/mail), install the profile, then Settings > General > About > Certificate Trust Settings > switch it on."
Write-Host "iOS Firefox also needs Settings > Firefox > Local Network. Your Wi-Fi network must be set to 'Private' in Windows."
Write-Host "Fullscreen on the iPhone: open the address above, tap the green + button at the top right (or Share > Add to Home Screen) and start Jarvis from the new JARVIS icon."
exit 0
