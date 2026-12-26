# Reads and changes the settings files of Jarvis: config.toml (as text, so comments and hand-made changes stay) and hud-settings.json.
# Used by install-jarvis.ps1, start-jarvis.ps1, voice-setup.ps1, document-search-setup.ps1 and jarvis-status.ps1.
# Dot-source it; it loads jarvis-common.ps1 itself and only defines a constant and functions.
. (Join-Path $PSScriptRoot 'jarvis-common.ps1')

# The Hue tools of config.toml from before v1.64.
$script:JarvisLegacyHueTools = 'hue_lights', 'hue_set', 'hue_light_list', 'hue_all_set', 'hue_light'

function Get-TomlWithoutListItem {
  [OutputType([string])]
  param([string]$Text, [string[]]$Names)
  # Removes "name" entries from the string lists of a TOML file (tools = ["web_search", "hue_set", ...]) and tidies a trailing comma.
  foreach ($n in $Names) { $Text = [regex]::Replace($Text, '\s*"' + [regex]::Escape($n) + '",?', '') }
  return [regex]::Replace($Text, ',(\s*)\]', '$1]')
}

function Get-TomlWithListItem {
  [OutputType([string])]
  param([string]$Text, [string[]]$Names)
  # Adds missing names at the start of the tool list ([tools] enabled = ["web_search", ...]); the other entries and the comments stay as they are.
  $list = [regex]::Match($Text, '(?ms)^\[tools\][^\n]*\n(?:(?!^\[).)*?^[ \t]*enabled[ \t]*=[ \t]*\[(?<items>(?:"[^"\r\n]*"|''[^''\r\n]*''|#[^\r\n]*|[^\]"''#])*)\]')
  if (-not $list.Success) { Write-JarvisLog "no tool list in the settings, not added: $($Names -join ', ')"; return $Text }
  $items = $list.Groups['items']
  $present = @([regex]::Matches($items.Value, '#[^\r\n]*|["'']([^"''\r\n]+)["'']') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ })
  $missing = @($Names | Where-Object { $present -notcontains $_ } | ForEach-Object { "`"$_`"" })
  if (-not $missing.Count) { return $Text }
  # a list with one entry per line keeps that shape
  $lineStart = [regex]::Match($items.Value, '^[ \t]*\r?\n[ \t]*').Value
  if ($lineStart) { $added = -join ($missing | ForEach-Object { "$lineStart$_," }) }
  else { $added = $missing -join ', '; if ($present.Count) { $added += ', ' } }
  return $Text.Insert($items.Index, $added)
}

function Get-TomlWithEngine {
  [OutputType([string])]
  param([string]$Text, [ValidateSet('lmstudio', 'cloud')][string]$Engine)
  # The settings with [engine] default = "<Engine>". Only "lmstudio" and "cloud" are replaced: another engine was set by hand and stays.
  return [regex]::Replace($Text, '(?ms)(^\[engine\][ \t]*\r?$(?:(?!^\[).)*?^[ \t]*default[ \t]*=[ \t]*")(?:lmstudio|cloud)(?=")', ('${1}' + $Engine))
}

function Get-TomlWithOneHueTool {
  [OutputType([string])]
  param([string]$Text)
  # Settings from before v1.64 list the five tools of $JarvisLegacyHueTools; now one tool "hue" does it all.
  if ($Text -match '"hue"' -or $Text -notmatch '"hue_lights"') { return $Text }
  return (Get-TomlWithoutListItem ($Text -replace '"hue_lights"', '"hue"') $JarvisLegacyHueTools)
}

# config.toml [speech] section: used by voice-setup.ps1, start-jarvis.ps1, install-jarvis.ps1 and jarvis-status.ps1
function Get-SpeechBlock {
  [OutputType([System.Text.RegularExpressions.Match])]
  param([string]$Text)
  return [regex]::Match($Text, '(?ms)^\[speech\][ \t]*\r?\n(.*?)(?=^\[|\z)')
}

function Merge-SpeechValue {
  [OutputType([string])]
  param([string]$Text, [string]$Key, [string]$Value)
  # the settings with this text value in [speech]; the section and the key are added when they are missing
  $section = Get-SpeechBlock $Text
  $line = $Key + ' = "' + $Value + '"'
  if (-not $section.Success) { return ($Text.TrimEnd() + "`r`n`r`n[speech]`r`n" + $line + "`r`n") }
  $content = $section.Groups[1]
  $body = $content.Value
  $keyPattern = '(?m)^[ \t]*' + [regex]::Escape($Key) + '[ \t]*=[^\r\n]*'
  if ([regex]::IsMatch($body, $keyPattern)) { $newBody = [regex]::Replace($body, $keyPattern, $line.Replace('$', '$$')) }
  else { $newBody = $body.TrimEnd() + "`r`n" + $line + "`r`n`r`n" }
  return ($Text.Substring(0, $content.Index) + $newBody + $Text.Substring($content.Index + $content.Length))
}

function Get-SpeechValue {
  [OutputType([string])]
  param([string]$Text, [string]$Key)
  # one text value of the [speech] section, '' when it is not set
  return [regex]::Match((Get-SpeechBlock $Text).Groups[1].Value, '(?m)^[ \t]*' + [regex]::Escape($Key) + '[ \t]*=[ \t]*"([^"]*)"').Groups[1].Value
}

function Save-HudSetting([System.Collections.IDictionary]$Change) {
  # Writes the given settings into hud-settings.json and keeps all others. Throws when the file cannot be read or written.
  $all = [ordered]@{}
  if (Test-Path $JarvisHudSettingsFile) {
    $old = [System.IO.File]::ReadAllText($JarvisHudSettingsFile, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($p in $old.PSObject.Properties) { $all[$p.Name] = $p.Value }
  }
  foreach ($k in $Change.Keys) { $all[$k] = $Change[$k] }
  [System.IO.File]::WriteAllText($JarvisHudSettingsFile, ($all | ConvertTo-Json -Compress), $JarvisUtf8)
}

function Copy-UnreadableFile([string]$Path) {
  # Keeps a settings file that cannot be read as "<name>.bad" before a new one is written over it.
  $copy = "$Path.bad"
  try { Copy-Item -LiteralPath $Path $copy -Force -ErrorAction Stop; Write-JarvisLog "$Path is not readable, a new one is written. The old file is kept as $copy" }
  catch { Write-JarvisLog "$Path is not readable and could not be copied to ${copy}: $($_.Exception.Message)" }
}
