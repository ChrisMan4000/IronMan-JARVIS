# "Set up phone access" on the last page of the installer (2026-12-14, in the public installer since 2026-12-17).
# Runs tools\setup-remote-access.ps1 (certificate, password, firewall rule; finished parts are skipped) in a window you can read.
# Before that: a restored certificate made for another address of this PC is put aside, so a fitting one is made.
$ErrorActionPreference = 'Continue'
$gw = Join-Path $env:USERPROFILE '.openjarvis\gateway'
# uv and mkcert may have been installed a minute ago: read the search path again
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + (Join-Path $env:USERPROFILE '.local\bin')

$cert = Join-Path $gw 'cert.pem'
if (Test-Path -LiteralPath $cert) {
  $ip = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1).IPv4Address.IPAddress
  $names = ''; $end = [DateTime]::MaxValue
  try {
    $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($cert)
    $end = $c.NotAfter
    $names = ($c.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } | ForEach-Object { $_.Format($false) }) -join ' '
  } catch { Write-Host "The saved certificate could not be read: $($_.Exception.Message)" }
  $fits = $ip -and ($names -match ('(^|[^0-9.])' + [regex]::Escape($ip) + '($|[^0-9.])')) -and ($end -gt (Get-Date).AddDays(7))
  if ($ip -and -not $fits) {
    $n = 1; while (Test-Path -LiteralPath "$cert.old$n") { $n++ }
    foreach ($f in 'cert.pem','key.pem') { $p = Join-Path $gw $f; if (Test-Path -LiteralPath $p) { Move-Item -LiteralPath $p "$p.old$n" } }
    Write-Host "The saved certificate does not fit this PC's address ($ip). A new one is made."
  }
}

& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'setup-remote-access.ps1')
$rc = $LASTEXITCODE
if ($rc -ne 0) { Write-Host "Phone access is not finished. Run $PSScriptRoot\setup-remote-access.ps1 again." -ForegroundColor Yellow }
Write-Host ''
[void](Read-Host 'Press Enter to close this window')
exit $rc
