# Measures how long the app's window (UI) thread stays unresponsive, from outside the process.
# Sends WM_NULL with SendMessageTimeout every -IntervalMs; a reply only comes once the thread pumps
# messages again, so each reply time is how long the thread was busy. No input, no focus change.
# Prints "READY" once the window is found, then one JSON line when -DurationMs has passed.
param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [int]$DurationMs = 5000,
  [int]$IntervalMs = 10,
  [int]$ThresholdMs = 50,
  [string]$Title = 'tiles-explorer'
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class UiThreadProbe {
  delegate bool EnumProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lparam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  public static IntPtr Find(uint pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, _) => {
      uint owner; GetWindowThreadProcessId(hwnd, out owner);
      if (owner != pid) return true;
      var text = new StringBuilder(256); GetWindowText(hwnd, text, 256);
      if (text.ToString() == title) { found = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Run(IntPtr hwnd, int durationMs, int intervalMs, int thresholdMs) {
    var clock = Stopwatch.StartNew();
    var blocks = new List<string>();
    double worst = 0, blocked = 0; int samples = 0, failed = 0;
    while (clock.ElapsedMilliseconds < durationMs) {
      double start = clock.Elapsed.TotalMilliseconds;
      IntPtr result;
      IntPtr ok = SendMessageTimeout(hwnd, 0 /* WM_NULL */, IntPtr.Zero, IntPtr.Zero, 0 /* SMTO_NORMAL */, 30000, out result);
      double took = clock.Elapsed.TotalMilliseconds - start;
      samples++;
      if (ok == IntPtr.Zero) failed++;
      if (took > worst) worst = took;
      if (took >= thresholdMs) { blocked += took; blocks.Add("{\"atMs\":" + Math.Round(start) + ",\"ms\":" + Math.Round(took) + "}"); }
      Thread.Sleep(intervalMs);
    }
    return "{\"samples\":" + samples + ",\"failed\":" + failed + ",\"worstMs\":" + Math.Round(worst, 1) + ",\"blockedMs\":" + Math.Round(blocked) + ",\"blocks\":[" + string.Join(",", blocks) + "]}";
  }
}
'@
$hwnd = [IntPtr]::Zero
for ($i = 0; $i -lt 300 -and $hwnd -eq [IntPtr]::Zero; $i++) {
  $hwnd = [UiThreadProbe]::Find([uint32]$AppPid, $Title)
  if ($hwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 50 }
}
if ($hwnd -eq [IntPtr]::Zero) { throw "No '$Title' window for process $AppPid" }
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
[Console]::Out.WriteLine([UiThreadProbe]::Run($hwnd, $DurationMs, $IntervalMs, $ThresholdMs))
