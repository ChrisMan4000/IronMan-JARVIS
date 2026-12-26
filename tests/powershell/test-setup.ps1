# Dot-sourced first by every *.Tests.ps1 here. Gives them $project and Get-FunctionText, and a temp folder as the user folder: the scripts take
# their settings folder from USERPROFILE when they are loaded, so the tests stay out of the real one.
# The tests change nothing on the PC: programs and Windows commands are replaced by functions of the same name.
# Run all in Windows PowerShell 5.1, which has Pester 3.4 built in:
#   powershell -NoProfile -Command "Invoke-Pester -Script tests\powershell"
$project = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$realProfile = $env:USERPROFILE
$env:USERPROFILE = Join-Path $env:TEMP ('jarvis-profile-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force (Join-Path $env:USERPROFILE '.openjarvis') | Out-Null

function Get-FunctionText([string]$File, [string[]]$Name) {
  # the source of the named functions of a script, for scripts that must not run in a test
  $tree = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $project $File), [ref]$null, [ref]$null)
  $all = $tree.FindAll({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)
  $text = @($all | Where-Object { $Name -contains $_.Name } | ForEach-Object { $_.Extent.Text })
  if ($text.Count -ne $Name.Count) { throw "$File does not define all of: $($Name -join ', ')" }
  return ($text -join "`n")
}

function Restore-UserProfile {
  # at the end of every test file
  Remove-Item $env:USERPROFILE -Recurse -Force -ErrorAction SilentlyContinue
  $env:USERPROFILE = $realProfile
}
