# IronMan J.A.R.V.I.S.: removes what the optional parts added to Windows itself. Needs administrator rights (the uninstallers ask Windows for them).
#  - fan monitor (tools\install-fan-monitor.ps1 / setup-fan-monitor.ps1): the scheduled task, the firewall rule that blocks port 8085, and the
#    LibreHardwareMonitor folder - the folder ONLY if it carries the marker file of install-fan-monitor.ps1 (a copy you installed yourself stays)
#  - LAN gateway (tools\setup-remote-access.ps1): the firewall rule that opens port 8443 to the home network
# Exit code 0 when everything is gone, 1 when something is left (the messages say what).
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')

function Uninstall-FanFolder([string]$Folder) {
  # Deletes the folder with administrator rights, but only when our marker file is in it. False when something of ours is left.
  if (-not (Test-Path $Folder)) { return $true }
  if (-not (Test-Path (Join-Path $Folder $JarvisFanMarker))) {
    Write-Host "$Folder was not installed by IronMan J.A.R.V.I.S. (no marker file), so it stays."
    return $true
  }
  Start-Sleep -Seconds 1   # LibreHardwareMonitor needs a moment to release its files
  Remove-Item $Folder -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path $Folder) { Write-Host "Could not remove everything in $Folder (a file is still in use?)."; return $false }
  Write-Host "Removed $Folder."
  return $true
}

if (-not (Test-IsAdministrator)) { Write-Host "Please run this as administrator."; exit 1 }
$complete = $true

Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force
if (Get-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $JarvisFanTaskName -Confirm:$false -ErrorAction SilentlyContinue
  if (Get-ScheduledTask -TaskName $JarvisFanTaskName -ErrorAction SilentlyContinue) { $complete = $false; Write-Host "Could not remove the scheduled task '$JarvisFanTaskName'." }
  else { Write-Host "Removed the scheduled task '$JarvisFanTaskName'." }
}
foreach ($rule in $JarvisFanFirewallRule, $JarvisGatewayFirewallRule) {
  if (-not (Test-FirewallRule $rule)) { continue }
  netsh advfirewall firewall delete rule name="$rule" | Out-Null
  if (Test-FirewallRule $rule) { $complete = $false; Write-Host "Could not remove the firewall rule '$rule'." }
  else { Write-Host "Removed the firewall rule '$rule'." }
}
if (-not (Uninstall-FanFolder $JarvisFanFolder)) { $complete = $false }
if ($complete) { Write-Host "Done."; exit 0 }
exit 1
