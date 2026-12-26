# VM check: a drag that starts in a partly covered (background) window must not raise that window.
# Explorer's behaviour, measured on Windows 11 (2026-12-21), is the expectation: pressing in a background
# window keeps the window in front (B) in front; a plain click raises the source on button-up; a drag
# never raises it; after a drop or Esc, B is in front and active; a press in the active window changes
# nothing. Moving the window by its title bar raises it as soon as the move starts.
#   A = drag source (Tiles, or Explorer for the baseline), B = Explorer on C:\probe\B, overlapping A.
#   The drop point lies inside the A/B overlap, so it is only on B while A stays behind.
# Run in the Hyper-V test environment (hyperv-ui-test skill), Tiles started as a normal user:
#   hv start -Name <env>; hv push -Name <env> -Lease <t> -Path <folder with tiles-explorer.exe>
#   hv exec ... -Desktop -Code '[Environment]::SetEnvironmentVariable("TILES_EXPLORER_NO_SETUP_WIZARD","1","User")'
#   hv step launch -Medium -Target 'C:\sbx\app\tiles-explorer.exe' ...
#   hv exec -Name <env> -Lease <t> -Desktop -File app/tests/vm/background-drag-zorder.ps1
# The result is JSON on stdout; "pass" is false with "failures" listed when a snapshot differs.
# Set $Source to 'explorer' to re-measure the Explorer baseline (no Tiles needed).
$Source = 'tiles'
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class P {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy, data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KI { public short vk, scan; public int flags, time; public IntPtr extra; int pad1, pad2; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public int type; [FieldOffset(8)] public MI mi; [FieldOffset(8)] public KI ki; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  static void Mouse(int flags) { var i = new INPUT[1]; i[0].type = 0; i[0].mi.flags = flags; SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); }
  public static void Down() { Mouse(2); } public static void Up() { Mouse(4); }
  public static void Key(short vk, bool up) { var i = new INPUT[1]; i[0].type = 1; i[0].ki.vk = vk; i[0].ki.flags = up ? 2 : 0; SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); }
  public static void Unicode(char c) { var i = new INPUT[2]; i[0].type = 1; i[0].ki.scan = (short)c; i[0].ki.flags = 4; i[1].type = 1; i[1].ki.scan = (short)c; i[1].ki.flags = 6; SendInput(2, i, Marshal.SizeOf(typeof(INPUT))); }
  public static void Glide(int x0, int y0, int x1, int y1, int steps, int ms) { for (int s = 1; s <= steps; s++) { SetCursorPos(x0 + (x1 - x0) * s / steps, y0 + (y1 - y0) * s / steps); Thread.Sleep(ms); } }
  // Z position of h among visible top-level windows (0 = topmost).
  public static int Z(IntPtr h) { int n = 0; for (var w = GetTopWindow(IntPtr.Zero); w != IntPtr.Zero; w = GetWindow(w, 2)) { if (w == h) return n; n++; } return -1; }
  public static IntPtr TopAt(int x, int y) { return GetAncestor(WindowFromPoint(new System.Drawing.Point(x, y)), 2); }
}
'@ -ReferencedAssemblies System.Drawing

$log = [Collections.Generic.List[object]]::new()
function Open-Explorer([string]$dir) {
  $url = 'file:///' + ($dir -replace '\\', '/')
  Start-Process explorer.exe $dir
  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 200
    $w = (New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.LocationURL -eq $url } | Select-Object -First 1
    if ($w) { return [IntPtr]$w.HWND }
  }
  throw "explorer window for $dir not found"
}
function Find-Item([IntPtr]$hwnd, [string]$name) {
  $root = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $cond = New-Object Windows.Automation.OrCondition((New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $name)), (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, ($name -replace "\.txt$", ""))))
  for ($i = 0; $i -lt 30; $i++) {
    $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $cond)
    foreach ($e in $all) { $r = $e.Current.BoundingRectangle; if ($r.Width -gt 0) { return @{ x = [int]($r.X + [Math]::Min(30, $r.Width / 2)); y = [int]($r.Y + $r.Height / 2) } } }
    Start-Sleep -Milliseconds 300
  }
  throw "item $name not found"
}
function Snap([string]$label) {
  $fg = [P]::GetForegroundWindow()
  $who = if ($fg -eq $script:A) { 'A' } elseif ($fg -eq $script:B) { 'B' } else { "other:$fg" }
  $za = [P]::Z($script:A); $zb = [P]::Z($script:B)
  if ($script:C -and $fg -eq $script:C) { $who = 'C' }
  $entry = [ordered]@{ scene = $script:scene; at = $label; foreground = $who; front = $(if ($za -lt $zb) { 'A' } else { 'B' }); zA = $za; zB = $zb }
  if ($script:C) { $entry.zC = [P]::Z($script:C) }
  $log.Add($entry)
}
function Reset-Files {
  Remove-Item C:\probe\A\*, C:\probe\B\*, C:\probe\C\* -Force -ErrorAction SilentlyContinue
  New-Item C:\probe\A, C:\probe\B, C:\probe\C -ItemType Directory -Force | Out-Null
  1..3 | ForEach-Object { Set-Content "C:\probe\A\a$_.txt" "probe $_" }
}
function Front-B { [P]::SetCursorPos($bTitle.x, $bTitle.y) | Out-Null; Start-Sleep -Milliseconds 150; [P]::Down(); Start-Sleep -Milliseconds 60; [P]::Up(); Start-Sleep -Milliseconds 600 }
function Front-A { [P]::SetCursorPos($aTitle.x, $aTitle.y) | Out-Null; Start-Sleep -Milliseconds 150; [P]::Down(); Start-Sleep -Milliseconds 60; [P]::Up(); Start-Sleep -Milliseconds 600 }

Reset-Files
if ($Source -eq 'explorer') {
  $A = Open-Explorer 'C:\probe\A'
} else {
  $A = [IntPtr](Get-Process tiles-explorer | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
}
[P]::ShowWindow($A, 9) | Out-Null
[P]::SetWindowPos($A, [IntPtr]::Zero, 40, 40, 1100, 800, 0x40) | Out-Null
$aTitle = @{ x = 400; y = 52 }
if ($Source -eq 'tiles') {
  Front-A
  [P]::Key(0x11, $false); [P]::Key(0x4C, $false); [P]::Key(0x4C, $true); [P]::Key(0x11, $true); Start-Sleep -Milliseconds 400
  'C:\probe\A'.ToCharArray() | ForEach-Object { [P]::Unicode($_) }; Start-Sleep -Milliseconds 200
  [P]::Key(0x0D, $false); [P]::Key(0x0D, $true); Start-Sleep -Milliseconds 1500
}
$B = Open-Explorer 'C:\probe\B'
[P]::ShowWindow($B, 9) | Out-Null
[P]::SetWindowPos($B, [IntPtr]::Zero, 700, 200, 1000, 760, 0x40) | Out-Null
$bTitle = @{ x = 1200; y = 212 }
$bDrop = @{ x = 1050; y = 600 }  # inside the A/B overlap: only reachable when A stays behind B
Start-Sleep -Milliseconds 800

function Item { $it = Find-Item $A 'a1.txt'; if ([P]::TopAt($it.x, $it.y) -ne $A) { throw "a1.txt at $($it.x),$($it.y) is covered" }; $it }

# Scene 1: plain click on a background window (no drag).
$scene = 'click'; Front-B; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 400; Snap 'down'
[P]::Up(); Start-Sleep -Milliseconds 600; Snap 'up'

# Scene 2: drag from the background window and drop on B.
Reset-Files; Start-Sleep -Milliseconds 800
$scene = 'drag-drop'; Front-B; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300; Snap 'down'
[P]::Glide($it.x, $it.y, $it.x + 40, $it.y + 10, 20, 15); Start-Sleep -Milliseconds 500; Snap 'dragging'
[P]::Glide($it.x + 40, $it.y + 10, $bDrop.x, $bDrop.y, 40, 15); Start-Sleep -Milliseconds 600; Snap 'over-B'
$overB = [P]::TopAt($bDrop.x, $bDrop.y) -eq $B
[P]::Up(); Start-Sleep -Milliseconds 1500; Snap 'dropped'
$moved = Test-Path C:\probe\B\a1.txt

# Scene 3: drag from the background window, cancel with Esc.
Reset-Files; Start-Sleep -Milliseconds 800
$scene = 'drag-cancel'; Front-B; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300
[P]::Glide($it.x, $it.y, $bDrop.x, $bDrop.y, 50, 15); Start-Sleep -Milliseconds 500; Snap 'over-B'
[P]::Key(0x1B, $false); Start-Sleep -Milliseconds 100; [P]::Key(0x1B, $true); Start-Sleep -Milliseconds 300
[P]::Up(); Start-Sleep -Milliseconds 800; Snap 'cancelled'

# Scene 4: A already in front and active, drag to B's visible part (must not change).
Reset-Files; Start-Sleep -Milliseconds 800
$scene = 'active-drag'; Front-B; Front-A; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300
[P]::Glide($it.x, $it.y, 1500, 900, 50, 15); Start-Sleep -Milliseconds 500; Snap 'dragging'
[P]::Key(0x1B, $false); Start-Sleep -Milliseconds 100; [P]::Key(0x1B, $true); Start-Sleep -Milliseconds 300
[P]::Up(); Start-Sleep -Milliseconds 800; Snap 'cancelled'

# Scene 6: drag from the background window and drop on its own visible part (same folder: nothing
# happens); the source is raised when the drag ends over it.
Reset-Files; Start-Sleep -Milliseconds 800
$scene = 'drop-on-self'; Front-B; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300
[P]::Glide($it.x, $it.y, 550, 700, 40, 15); Start-Sleep -Milliseconds 500; Snap 'over-A'
[P]::Up(); Start-Sleep -Milliseconds 1200; Snap 'dropped'

# Scene 7: three windows, B (front, active) > C > A. After Esc over B, B is still the active front window
# and C did not jump above it.
$C = Open-Explorer 'C:\probe\C'
[P]::ShowWindow($C, 9) | Out-Null
[P]::SetWindowPos($C, [IntPtr]::Zero, 150, 450, 500, 380, 0x40) | Out-Null
Start-Sleep -Milliseconds 600
$cTitle = @{ x = 400; y = 462 }
Reset-Files; Start-Sleep -Milliseconds 800
$scene = 'three-windows'
[P]::SetCursorPos($cTitle.x, $cTitle.y) | Out-Null; Start-Sleep -Milliseconds 150; [P]::Down(); Start-Sleep -Milliseconds 60; [P]::Up(); Start-Sleep -Milliseconds 600
Front-B; Snap 'before'
$it = Item; [P]::SetCursorPos($it.x, $it.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300
[P]::Glide($it.x, $it.y, $bDrop.x, $bDrop.y, 50, 15); Start-Sleep -Milliseconds 500; Snap 'over-B'
[P]::Key(0x1B, $false); Start-Sleep -Milliseconds 100; [P]::Key(0x1B, $true); Start-Sleep -Milliseconds 300
[P]::Up(); Start-Sleep -Milliseconds 800; Snap 'cancelled'

if ($Source -eq 'tiles') {
# Scene 5 (last: it moves the window): press the title bar of the background window and move it (raises when the move starts).
$scene = 'move-window'; Front-B; Snap 'before'
[P]::SetCursorPos($aTitle.x, $aTitle.y) | Out-Null; Start-Sleep -Milliseconds 200
[P]::Down(); Start-Sleep -Milliseconds 300
[P]::Glide($aTitle.x, $aTitle.y, $aTitle.x + 80, $aTitle.y + 20, 20, 15); Start-Sleep -Milliseconds 400; Snap 'moving'
[P]::Up(); Start-Sleep -Milliseconds 600; Snap 'released'
$r = New-Object P+RECT; [P]::GetWindowRect($A, [ref]$r) | Out-Null; $movedTo = "$($r.L),$($r.T)"
}

$expected = [ordered]@{
  'click/down' = 'B'; 'click/up' = 'A'
  'drag-drop/down' = 'B'; 'drag-drop/dragging' = 'B'; 'drag-drop/over-B' = 'B'; 'drag-drop/dropped' = 'B'
  'drag-cancel/over-B' = 'B'; 'drag-cancel/cancelled' = 'B'
  'active-drag/dragging' = 'A'; 'active-drag/cancelled' = 'A'
  'move-window/moving' = 'A'; 'move-window/released' = 'A'
  'drop-on-self/over-A' = 'B'; 'drop-on-self/dropped' = 'A'
  'three-windows/over-B' = 'B'; 'three-windows/cancelled' = 'B'
}
$finalForeground = @{ 'click/up' = 'A'; 'drag-drop/dropped' = 'B'; 'drag-cancel/cancelled' = 'B'; 'active-drag/cancelled' = 'A'; 'drop-on-self/dropped' = 'A'; 'three-windows/cancelled' = 'B' }
$failures = [Collections.Generic.List[string]]::new()
foreach ($s in $log) {
  $key = "$($s.scene)/$($s.at)"
  if ($expected.Contains($key) -and $s.front -ne $expected[$key]) { $failures.Add("$key front $($s.front), expected $($expected[$key])") }
  if ($finalForeground.ContainsKey($key) -and $s.foreground -ne $finalForeground[$key]) { $failures.Add("$key foreground $($s.foreground), expected $($finalForeground[$key])") }
}
foreach ($s in $log | Where-Object { $_.scene -eq 'three-windows' -and $_.Contains('zC') }) {
  if (-not ($s.zB -lt $s.zC -and $s.zC -lt $s.zA)) { $failures.Add("three-windows/$($s.at) order B=$($s.zB) C=$($s.zC) A=$($s.zA), expected B > C > A") }
}
if (-not $overB) { $failures.Add('drop point was not on B') }
if (-not $moved) { $failures.Add('a1.txt did not reach C:\probe\B') }

[ordered]@{ source = $Source; pass = ($failures.Count -eq 0); failures = $failures; overB = $overB; droppedInB = $moved; windowAt = $movedTo; snaps = $log } | ConvertTo-Json -Depth 4
