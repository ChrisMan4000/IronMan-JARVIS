# Contract tests between the PowerShell helpers and the Inno Setup wizard (installer\ironman-jarvis.iss):
# the line formats the scripts write must be the ones the wizard reads, and shared lists must not drift apart.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-common.ps1')
$iss = [System.IO.File]::ReadAllText((Join-Path $project 'installer\ironman-jarvis.iss'))
$tmp = Join-Path $env:USERPROFILE 'wizard'
New-Item -ItemType Directory -Force $tmp | Out-Null

# The wizard's temp folder: the three helper scripts and jarvis-common.ps1, nothing else of the project. In its place stands a file that loads
# the real one and answers for the PC: no question reaches the real graphics card or LM Studio.
foreach ($file in 'installer\list-llms.ps1', 'tools\voice-rec.ps1') { Copy-Item (Join-Path $project $file) $tmp }
Copy-Item (Join-Path $project 'tools\jarvis-common.ps1') (Join-Path $tmp 'real-common.ps1')
function Invoke-WizardHelper([string]$Script, [int]$Vram, [string[]]$Argument = @()) {
  # the exit code and the lines of a helper script on a PC with this much graphics memory (GB) and one model in LM Studio
  [System.IO.File]::WriteAllText((Join-Path $tmp 'jarvis-common.ps1'), @"
. (Join-Path `$PSScriptRoot 'real-common.ps1')
function Get-HardwareInfo { return [pscustomobject]@{ Vram = $Vram; Ram = 32; Nvidia = (`$$($Vram -gt 0)); Arm = `$false } }
function Get-LmsCommand { return 'lms' }
function Get-DownloadedModel { return [pscustomobject]@{ modelKey = 'a/b'; sizeBytes = 2.5GB } }
"@)
  $out = Join-Path $tmp 'out.txt'
  Remove-Item $out -ErrorAction SilentlyContinue
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $tmp $Script) -Out $out @Argument | Out-Null
  return [pscustomobject]@{ Code = $LASTEXITCODE; Lines = @(Get-Content $out) }
}

Describe 'installer\list-llms.ps1 -> wizard model page' {
  foreach ($case in @(@{ Vram = 0; Tier = 1 }, @{ Vram = 12; Tier = 2 }, @{ Vram = 24; Tier = 3 })) {
    $result = Invoke-WizardHelper -Script 'list-llms.ps1' -Vram $case.Vram
    It "recommends size $($case.Tier) for $($case.Vram) GB, then lists the three sizes and the installed model" {
      $result.Code | Should Be 0
      $result.Lines.Count | Should Be 5
      $result.Lines[0] | Should Be "REC|$($case.Tier)|$($case.Vram)|32"
      for ($i = 0; $i -lt 3; $i++) { $result.Lines[$i + 1].StartsWith("TIER|$($i + 1)|$($JarvisModelTiers[$i].Id)|") | Should Be $true }
      $result.Lines[4] | Should Be 'MODEL|a/b|2.5'
    }
  }
  It 'is read by the wizard (all three tags)' { foreach ($tag in 'REC|', 'TIER|', 'MODEL|') { $iss.Contains("Pos('$tag', L) = 1") | Should Be $true } }
}

Describe 'tools\voice-rec.ps1 -> wizard voice page' {
  foreach ($case in @(@{ Vram = 0; Start = 'HW|0|32|0|0,WHISPER|small,VOICE|kokoro,FREE|-8.2' }, @{ Vram = 24; Start = 'HW|24|32|1|0,WHISPER|large-v3,VOICE|chatterbox,FREE|15.8' })) {
    $result = Invoke-WizardHelper -Script 'voice-rec.ps1' -Vram $case.Vram -Argument '-LlmGB', '6.7'
    It "gives its advice for $($case.Vram) GB, then every Whisper size in order" {
      $result.Code | Should Be 0
      $result.Lines[0..3] -join ',' | Should Be $case.Start
      $rest = @($result.Lines | Select-Object -Skip 4)
      @($rest | Where-Object { $_ -notlike 'WOPT|*' }).Count | Should Be 0
      (@($rest | ForEach-Object { ($_ -split '\|')[1] }) -join ',') | Should Be ($JarvisWhisperIds -join ',')
    }
  }
  It 'is read by the wizard (all tags)' { foreach ($tag in 'HW|', 'WHISPER|', 'VOICE|', 'FREE|', 'WOPT|') { $iss.Contains("Pos('$tag', L) = 1") | Should Be $true } }
}

Describe 'the helper scripts in the wizard folder' {
  It 'use nothing of the libraries that are not copied there' {
    $missing = @()
    $elsewhere = @(Get-ChildItem (Join-Path $project 'tools') -Filter 'jarvis-*.ps1' | Where-Object { $_.Name -ne 'jarvis-common.ps1' } | ForEach-Object {
        [regex]::Matches([System.IO.File]::ReadAllText($_.FullName), '(?m)^function ([\w-]+)|^(\$)script:(\w+)') | ForEach-Object { $_.Groups[1].Value + $_.Groups[2].Value + $_.Groups[3].Value } })
    ($elsewhere -contains 'Install-TierModel' -and $elsewhere -contains '$JarvisDefaultContext') | Should Be $true
    foreach ($file in 'installer\list-llms.ps1', 'tools\voice-rec.ps1', 'tools\model-search.ps1', 'tools\jarvis-common.ps1') {
      $code = (Get-Content (Join-Path $project $file) | Where-Object { $_ -notmatch '^\s*#' }) -replace '\s#.*$', '' -join "`n"
      foreach ($name in $elsewhere) { if ($code -match ('(?<![\w-])' + [regex]::Escape($name) + '(?![\w-])')) { $missing += "$file $name" } }
    }
    $missing -join ', ' | Should Be ''
  }
}

Describe 'wizard <-> install-jarvis.ps1' {
  It 'ships jarvis-common.ps1 with the helper scripts it runs from its temp folder' {
    $iss.Contains('Source: "..\tools\jarvis-common.ps1"; Flags: dontcopy') | Should Be $true
    ([regex]::Matches($iss, "ExtractTemporaryFile\('jarvis-common.ps1'\)")).Count | Should Be 3
  }
  It 'passes only model tiers that exist' {
    foreach ($m in [regex]::Matches($iss, '-ModelTier (\d)')) { @($JarvisModelTiers | Where-Object { "$($_.Tier)" -eq $m.Groups[1].Value }).Count | Should Be 1 }
  }
  It 'passes only -Want switches that install-jarvis.ps1 declares' {
    $ps = [System.IO.File]::ReadAllText((Join-Path $project 'install-jarvis.ps1'))
    foreach ($m in [regex]::Matches($iss, "' (-Want\w+)")) { $ps.Contains('[switch]$' + $m.Groups[1].Value.Substring(1)) | Should Be $true }
  }
  It 'reads the progress lines the scripts write and the exit code line it adds itself' {
    $iss.Contains("Pos('STEP ', L) = 1") | Should Be $true
    $iss.Contains("Pos('EXIT|', L) = 1") -and $iss.Contains("''EXIT|''") | Should Be $true
  }
  It 'gets only known tags from the scripts (FAIL, RERUN and DONE come with an exit code, which is what the wizard acts on)' {
    $tags = foreach ($file in 'install-jarvis.ps1', 'tools\voice-setup.ps1', 'tools\document-search-setup.ps1') {
      $text = [System.IO.File]::ReadAllText((Join-Path $project $file))
      foreach ($m in [regex]::Matches($text, 'Write-WizardLine \S+ \(?["'']([A-Z]+)[ |]')) { $m.Groups[1].Value }
    }
    (($tags | Sort-Object -Unique) -join ',') | Should Be 'DONE,FAIL,RERUN,STEP'
  }
  It 'starts the script again for exit code 10, the one that goes with RERUN' {
    $iss.Contains('if Code <> 10 then Break;') | Should Be $true
    # the function ends its script, so it runs in one of its own: git is missing, also after winget
    $file = Join-Path $tmp 'rerun.ps1'; $status = Join-Path $tmp 'status.txt'
    Set-Content $file @(
      ". '$(Join-Path $project 'tools\jarvis-common.ps1')'", "`$StatusFile = '$status'",
      (Get-FunctionText 'install-jarvis.ps1' 'Install-MissingProgram'),
      'function Get-MissingProgram { "Git.Git" }', 'function winget { }', 'function Import-SessionPath { }', 'Install-MissingProgram -NoAsk', 'exit 0')
    & powershell -NoProfile -ExecutionPolicy Bypass -File $file | Out-Null
    $LASTEXITCODE | Should Be 10
    Get-Content $status | Should Be 'RERUN|programs installed'
  }
  It 'writes step numbers the progress bar has' {
    $ps = [System.IO.File]::ReadAllText((Join-Path $project 'install-jarvis.ps1'))
    foreach ($m in [regex]::Matches($ps, '(?:Write-InstallStep |STEP )(\d+)')) { ([int]$m.Groups[1].Value -le 10) | Should Be $true }
    $iss.Contains('ProgressGauge.Max := 10') | Should Be $true
  }
  It 'passes only providers install-jarvis.ps1 accepts' {
    $ps = [System.IO.File]::ReadAllText((Join-Path $project 'install-jarvis.ps1'))
    $allowed = [regex]::Match($ps, "ValidateSet\(([^)]*)\)\]\[string\]\`$ApiProvider").Groups[1].Value
    $body = [regex]::Match($iss, '(?s)function ApiProviderName\(\): String;.*?end;').Value
    $names = @([regex]::Matches($body, "Result := '([a-z]+)'"))
    $names.Count | Should Be 4
    foreach ($m in $names) { $allowed.Contains("'" + $m.Groups[1].Value + "'") | Should Be $true }
  }
  It 'passes only voices and Whisper sizes install-jarvis.ps1 accepts' {
    $ps = [System.IO.File]::ReadAllText((Join-Path $project 'install-jarvis.ps1'))
    $voices = [regex]::Match($ps, "ValidateSet\(([^)]*)\)\]\[string\]\`$TtsChoice").Groups[1].Value
    $body = [regex]::Match($iss, '(?s)function CbChoice\(\): String;.*?end;\s*end;').Value
    $names = @([regex]::Matches($body, "Result := '([a-z0-9-]+)'") | ForEach-Object { $_.Groups[1].Value }) + @([regex]::Matches($iss, "-TtsChoice ''([a-z]+)''") | ForEach-Object { $_.Groups[1].Value })
    $names.Count | Should Be 5
    foreach ($name in $names + $JarvisVoiceIds) { $voices.Contains("'$name'") | Should Be $true }
    $sizes = [regex]::Match($ps, "ValidateSet\(([^)]*)\)\]\[string\]\`$WhisperModel").Groups[1].Value
    foreach ($id in $JarvisWhisperIds) { $sizes.Contains("'$id'") | Should Be $true }   # the wizard shows the list of voice-rec.ps1
  }
  It 'removes the same user settings as jarvis-common.ps1 lists' { foreach ($n in $JarvisUserEnvVars) { $iss.Contains("'$n'") | Should Be $true } }
  It 'uses the uninstall helper that exists' { Test-Path (Join-Path $project 'tools\remove-windows-parts.ps1') | Should Be $true; $iss.Contains('remove-windows-parts.ps1') | Should Be $true }
}

Restore-UserProfile
