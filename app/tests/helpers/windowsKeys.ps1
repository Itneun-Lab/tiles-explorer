param([ValidateSet('Press','Windows','CloseExtra')][string]$Action,[int]$AppPid,[string]$Keys='',[int]$WaitMs=1200)
# Real OS keyboard input for native QA: browser accelerators (print, reload, find …) are
# handled by WebView2 before the page, so CDP key events cannot exercise them.
$ErrorActionPreference='Stop'
Add-Type @"
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public class QaKeys {
 public delegate bool EnumProc(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p,IntPtr l);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a,uint b,bool attach);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
 public static List<string> Windows(uint pid){
  var list=new List<string>();
  EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid&&IsWindowVisible(h)){var t=new StringBuilder(256);var c=new StringBuilder(256);GetWindowText(h,t,256);GetClassName(h,c,256);list.Add(h.ToInt64()+"|"+c+"|"+t);}return true;},IntPtr.Zero);
  return list;
 }
}
"@
$process=Get-Process -Id $AppPid -ErrorAction Stop
if($process.ProcessName -ne 'tiles-explorer'){throw 'Test PID is not Tiles Explorer'}
function Windows { [QaKeys]::Windows([uint32]$AppPid) }
if($Action -eq 'Windows'){ Windows | ConvertTo-Json -Compress; return }
if($Action -eq 'CloseExtra'){
 # Close every visible window of the app except its main window (e.g. a print dialog).
 $main=$process.MainWindowHandle.ToInt64()
 foreach($w in Windows){ $h=[long]($w -split '\|')[0]; if($h -ne $main){ $null=[QaKeys]::PostMessage([IntPtr]$h,0x0010,[IntPtr]::Zero,[IntPtr]::Zero) } }
 Start-Sleep -Milliseconds 400; Windows | ConvertTo-Json -Compress; return
}
$desktop=[QaKeys]::OpenInputDesktop(0,$false,256)
if($desktop -eq [IntPtr]::Zero){throw 'Desktop locked or inaccessible; no input sent'}
$null=[QaKeys]::CloseDesktop($desktop)
$main=$process.MainWindowHandle
if($main -eq [IntPtr]::Zero){throw 'App has no main window'}
$null=[QaKeys]::ShowWindow($main,9)
$fg=[QaKeys]::GetForegroundWindow();$fgPid=0;$fgThread=[QaKeys]::GetWindowThreadProcessId($fg,[ref]$fgPid)
$me=[QaKeys]::GetCurrentThreadId()
$null=[QaKeys]::AttachThreadInput($me,$fgThread,$true)
$null=[QaKeys]::SetForegroundWindow($main)
$null=[QaKeys]::AttachThreadInput($me,$fgThread,$false)
Start-Sleep -Milliseconds 250
if([QaKeys]::GetForegroundWindow() -ne $main){throw 'Could not focus the app window; no input sent'}
$codes=@{ctrl=0x11;shift=0x10;alt=0x12;f4=0x73;f5=0x74;f3=0x72;f7=0x76;f12=0x7B;left=0x25;right=0x27;enter=0x0D;escape=0x1B}
$parts=$Keys.ToLower() -split '\+' | ForEach-Object { if($codes.ContainsKey($_)){[byte]$codes[$_]}elseif($_.Length -eq 1){[byte][char]$_.ToUpper()}else{throw "Unknown key $_"} }
foreach($k in $parts){[QaKeys]::keybd_event($k,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 30}
[array]::Reverse($parts)
foreach($k in $parts){[QaKeys]::keybd_event($k,0,2,[UIntPtr]::Zero);Start-Sleep -Milliseconds 30}
Start-Sleep -Milliseconds $WaitMs
# A print dialog or other browser UI belongs to a WebView2 child process, so report focus too.
$after=[QaKeys]::GetForegroundWindow();$title=New-Object System.Text.StringBuilder 256;$null=[QaKeys]::GetWindowText($after,$title,256)
@{windows=@(Windows);foreground=($after -eq $main);foregroundTitle=$title.ToString()} | ConvertTo-Json -Compress
