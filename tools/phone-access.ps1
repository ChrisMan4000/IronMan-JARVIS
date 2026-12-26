# "Set up phone access" on the last page of the installer.
# Runs tools\setup-remote-access.ps1 (certificate, password, firewall rule; finished parts are skipped) in a window you can read.
# Before that: a restored certificate made for another address of this PC is put aside, so a fitting one is made.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')

function Test-CertificateFit([string]$Address, [string]$Name, [datetime]$End) {
  # True when the certificate names this address (Name: all its names in one text) and is valid for at least another week.
  $wholeAddress = '(^|[^0-9.])' + [regex]::Escape($Address) + '($|[^0-9.])'   # whole numbers only: 10.0.0.5 is not in 10.0.0.50
  return ($Name -match $wholeAddress -and $End -gt (Get-Date).AddDays(7))
}

function Move-OldCertificate([string]$Folder) {
  # puts the certificate and its key aside under the first free number: cert.pem.old1, key.pem.old1. Throws when that fails.
  $number = 1
  while (Test-Path -LiteralPath (Join-Path $Folder "cert.pem.old$number")) { $number++ }
  foreach ($name in 'cert.pem', 'key.pem') {
    $file = Join-Path $Folder $name
    if (Test-Path -LiteralPath $file) { Move-Item -LiteralPath $file "$file.old$number" -ErrorAction Stop }
  }
}

Import-SessionPath
$env:Path += ';' + (Join-Path $env:USERPROFILE '.local\bin')   # uv's own installer puts uv there

$cert = Join-Path $JarvisGatewayDir 'cert.pem'
if (Test-Path -LiteralPath $cert) {
  $ip = Get-HomeNetworkAddress
  $names = ''
  $end = [DateTime]::MaxValue
  try {
    $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($cert)
    $end = $c.NotAfter
    $names = ($c.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } | ForEach-Object { $_.Format($false) }) -join ' '
  } catch { Write-Host "The saved certificate could not be read: $($_.Exception.Message)" }
  if ($ip -and -not (Test-CertificateFit -Address $ip -Name $names -End $end)) {
    try { Move-OldCertificate $JarvisGatewayDir }
    catch {   # setup-remote-access.ps1 would keep the certificate that does not fit
      Write-Host "The saved certificate does not fit this PC's address ($ip) and could not be put aside: $($_.Exception.Message). Delete cert.pem and key.pem in $JarvisGatewayDir and run $PSCommandPath again." -ForegroundColor Red
      [void](Read-Host 'Press Enter to close this window')
      exit 1
    }
    Write-Host "The saved certificate does not fit this PC's address ($ip). A new one is made."
  }
}

& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'setup-remote-access.ps1')
$rc = $LASTEXITCODE
if ($rc -ne 0) { Write-Host "Phone access is not finished. Run $PSScriptRoot\setup-remote-access.ps1 again." -ForegroundColor Yellow }
Write-Host ''
[void](Read-Host 'Press Enter to close this window')
exit $rc
