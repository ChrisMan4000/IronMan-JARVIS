# Finds, minimises and closes the terminal windows of Jarvis. Used by start-jarvis.ps1 and stop-jarvis.ps1.
# Dot-source it; it only defines functions. Call Import-JarvisWindowApi once before the others.

function Import-JarvisWindowApi {
  # makes the window functions of Windows available as [JarvisWin.User32]::FindWindow(...)
  if ('JarvisWin.User32' -as [type]) { return }
  Add-Type -Namespace JarvisWin -Name User32 -MemberDefinition @'
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string title);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
'@
}

function Get-WindowProcessId {
  [OutputType([int])]
  param([IntPtr]$Window)
  # the program a window belongs to
  $id = [uint32]0
  [void][JarvisWin.User32]::GetWindowThreadProcessId($Window, [ref]$id)
  return [int]$id
}

function Get-TerminalWindow {
  [OutputType([IntPtr])]
  param()
  # every window of Windows Terminal, also those that are not part of Jarvis
  $window = [IntPtr]::Zero
  do {
    # [NullString]::Value: a real null title (PowerShell would pass $null as an empty string, which matches no window)
    $window = [JarvisWin.User32]::FindWindowEx([IntPtr]::Zero, $window, 'CASCADIA_HOSTING_WINDOW_CLASS', [NullString]::Value)
    if ($window -ne [IntPtr]::Zero) { $window }
  } while ($window -ne [IntPtr]::Zero)
}

function Get-JarvisWindow {
  [OutputType([IntPtr])]
  param([string[]]$Title, [string]$HandleFile)
  # The Jarvis terminal windows: by their tab title, and those start-jarvis.ps1 remembered in HandleFile
  # (a title may have changed after the programs in the window were ended).
  foreach ($text in $Title) {
    $window = [JarvisWin.User32]::FindWindow([NullString]::Value, $text)
    if ($window -ne [IntPtr]::Zero) { $window }
  }
  foreach ($line in (Get-Content $HandleFile -ErrorAction SilentlyContinue)) {
    if ($line -notmatch '^\d+$') { continue }
    $window = [IntPtr][int64]$line
    if ([JarvisWin.User32]::IsWindow($window)) { $window }
  }
}

function Send-CloseMessage([IntPtr]$Window) {
  # like a click on the X of the window
  [void][JarvisWin.User32]::PostMessage($Window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)   # 0x10 = WM_CLOSE
}

function Close-JarvisWindow([IntPtr[]]$Window, [IntPtr[]]$TerminalWindow) {
  # Windows Terminal asks "Close all tabs?" when a window with several tabs is closed. Everything in the Jarvis window is already stopped, so
  # its Windows Terminal process is ended instead, but only when it has no other window (TerminalWindow: from Get-TerminalWindow).
  $windowCount = @{}   # process id -> number of its terminal windows
  foreach ($terminal in $TerminalWindow) { $windowCount[(Get-WindowProcessId $terminal)]++ }
  foreach ($target in ($Window | Sort-Object -Unique)) {
    $id = Get-WindowProcessId $target
    $program = (Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName
    if ($program -eq 'WindowsTerminal' -and $windowCount[$id] -eq 1) { taskkill /PID $id /F 2>&1 | Out-Null }
    else { Send-CloseMessage $target }
  }
}
