# Unit tests for tools\jarvis-settings.ps1: config.toml and hud-settings.json.
. (Join-Path $PSScriptRoot 'test-setup.ps1')
. (Join-Path $project 'tools\jarvis-settings.ps1')

Describe 'Get-TomlWithoutListItem' {
  $toml = "tools = [`r`n  `"web_search`",`r`n  `"hue_set`",`r`n  `"tado_heating`"`r`n]`r`nother = 1"
  It 'removes the named entries and keeps the others' {
    $r = Get-TomlWithoutListItem $toml @('hue_set', 'tado_heating')
    $r | Should Match '"web_search"'
    $r | Should Not Match 'hue_set|tado_heating'
    $r | Should Not Match ',\s*\]'
    $r | Should Match 'other = 1'
  }
  It 'does not touch names that only start the same way' { Get-TomlWithoutListItem '["hue_set_extra"]' @('hue_set') | Should Be '["hue_set_extra"]' }
}

Describe 'Get-TomlWithListItem' {
  It 'adds a missing tool to a list with one entry per line and keeps the rest, comments too' {
    $toml = "[tools]`r`n# enabled = [`"x`"]`r`nenabled = [`r`n  `"web_search`",`r`n  `"my_tool`"  # my own [test] `"hue`"`r`n]`r`n[agent]`r`nenabled = [`"a`"]"
    $r = Get-TomlWithListItem $toml @('hue', 'web_search')
    $r | Should Be $toml.Replace("enabled = [`r`n  `"web", "enabled = [`r`n  `"hue`",`r`n  `"web")
  }
  It 'adds to a list on one line and to an empty one' {
    Get-TomlWithListItem "[tools]`nenabled = [`"a`"]" @('b', 'a', 'c') | Should Be "[tools]`nenabled = [`"b`", `"c`", `"a`"]"
    Get-TomlWithListItem "[tools]`nenabled = []" @('b') | Should Be "[tools]`nenabled = [`"b`"]"
  }
  It 'changes nothing when the tools are there or [tools] has no list' {
    foreach ($toml in "[tools]`nenabled = ['a', `"b`"]", "[tools]`nenabled = `"a,b`"`n[x]`nenabled = [`"c`"]") { Get-TomlWithListItem $toml @('b') | Should Be $toml }
  }
  It 'puts a removed tool back' {
    $toml = "[tools]`nenabled = [`n  `"web_search`",`n  `"hue`"`n]`n"
    $without = Get-TomlWithoutListItem $toml @('hue')
    $without | Should Not Match 'hue'
    Get-TomlWithListItem $without @('hue') | Should Match '"hue",\n  "web_search"\n\]'
  }
}

Describe 'Copy-UnreadableFile' {
  It 'keeps the old content under another name and notes it' {
    $file = Join-Path $JarvisConfigDir 'list.json'
    [System.IO.File]::WriteAllText($file, '{broken')
    Copy-UnreadableFile $file
    [System.IO.File]::ReadAllText("$file.bad") | Should Be '{broken'
    Get-Content $JarvisLogFile -Raw | Should Match 'list\.json\.bad'
  }
}

Describe 'Merge-SpeechValue' {
  It 'adds a [speech] section when there is none' {
    $r = Merge-SpeechValue "[server]`r`nport = 1" 'model' 'small'
    $r | Should Match '\[speech\]\r\nmodel = "small"'
    $r | Should Match 'port = 1'
  }
  It 'replaces an existing key only inside [speech]' {
    $r = Merge-SpeechValue "[speech]`r`nmodel = `"base`"`r`n[other]`r`nmodel = `"keep`"" 'model' 'large-v3'
    $r | Should Match '\[speech\]\r\nmodel = "large-v3"'
    $r | Should Match '\[other\]\r\nmodel = "keep"'
  }
  It 'adds a missing key to the [speech] section' {
    $r = Merge-SpeechValue "[speech]`r`nmodel = `"base`"`r`n" 'device' 'cuda'
    (Get-SpeechBlock $r).Groups[1].Value | Should Match 'device = "cuda"'
  }
  It 'writes a dollar sign literally' { Merge-SpeechValue "[speech]`r`nvoice_id = `"x`"" 'voice_id' 'C:/a$1b' | Should Match 'voice_id = "C:/a\$1b"' }
}

Describe 'Get-TomlWithEngine' {
  $toml = "[engine]`r`ndefault = `"lmstudio`"`r`n`r`n[other]`r`ndefault = `"cloud`"`r`n"
  It 'switches to the provider and back to exactly the same text' {
    $cloud = Get-TomlWithEngine $toml 'cloud'
    $cloud | Should Match '\[engine\]\r\ndefault = "cloud"'
    Get-TomlWithEngine $cloud 'lmstudio' | Should Be $toml
  }
  It 'only touches [engine]' { Get-TomlWithEngine "[engine]`nhost = 1`n[other]`ndefault = `"cloud`"" 'lmstudio' | Should Be "[engine]`nhost = 1`n[other]`ndefault = `"cloud`"" }
  It 'keeps an engine that was set by hand' { Get-TomlWithEngine "[engine]`ndefault = `"ollama`"" 'cloud' | Should Be "[engine]`ndefault = `"ollama`"" }
}

Describe 'Get-TomlWithOneHueTool' {
  It 'replaces the old Hue tools by one' { Get-TomlWithOneHueTool '["web_search", "hue_lights", "hue_set", "hue_light"]' | Should Be '["web_search", "hue"]' }
  It 'leaves current settings alone' { Get-TomlWithOneHueTool '["hue", "web_search"]' | Should Be '["hue", "web_search"]' }
}

Describe 'Get-SpeechValue' {
  $toml = "[x]`nmodel = `"no`"`n[speech]`nmodel = `"small`"`n  tts_backend = `"none`"`n"
  It 'reads a value of [speech] only' { Get-SpeechValue $toml 'model' | Should Be 'small'; Get-SpeechValue $toml 'tts_backend' | Should Be 'none' }
  It 'gives an empty text for a missing key' { Get-SpeechValue $toml 'voice_id' | Should Be '' }
}

Describe 'Save-HudSetting' {
  It 'creates the file, then changes only the given settings' {
    Save-HudSetting @{ qv = $true }
    [System.IO.File]::WriteAllText($JarvisHudSettingsFile, '{"voice":"x","qv":true}')
    Save-HudSetting @{ qv = $false; qm = $true }
    $s = Get-Content $JarvisHudSettingsFile -Raw | ConvertFrom-Json
    $s.voice | Should Be 'x'; $s.qv | Should Be $false; $s.qm | Should Be $true
  }
  It 'throws and keeps a file it cannot read' {
    [System.IO.File]::WriteAllText($JarvisHudSettingsFile, '{broken')
    { Save-HudSetting @{ qv = $true } } | Should Throw
    [System.IO.File]::ReadAllText($JarvisHudSettingsFile) | Should Be '{broken'
  }
}

Restore-UserProfile
